import { Controller, Get, Injectable, Logger, Optional, Query, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { createReadStream } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Database } from '../database.js';
import { Environment } from '../environment.js';

/**
 * Invite-carrying Android download (2026-11-24, docs/handoff/OWNLINE-INVITE-APK-TASK.md). The invite code is written into a
 * custom field of the APK Signing Block (ID 0x4F4C4956). v2/v3 signatures do not cover unknown block fields, so the
 * signature stays valid; the app reads the field back from its own installed base.apk. The file is streamed in pieces and
 * never held in memory. Any problem falls back to a 302 to the plain package: a download must never fail on the invite.
 */
export const OWNLINE_DOWNLOAD_DIR = '/srv/ownline/downloads/android';
export const OWNLINE_PLAIN_APK_PATH = '/download/android/OwnLine-latest.apk';
export const DUPLEX_DOWNLOAD_DIR = '/srv/duplex/downloads/android';
export const DUPLEX_PLAIN_APK_PATH = '/download/android/NoonPing-latest.apk';
const OWNLINE_LATEST = 'OwnLine-latest.apk';
const DUPLEX_LATEST = 'NoonPing-latest.apk';
const ID_INVITE = 0x4F4C4956;
const ID_PAD = 0x42726577;
const MAGIC = Buffer.from('APK Sig Block 42', 'latin1');
const CODE_PATTERN = /^[A-Z0-9]{4,16}$/;

interface SigField { id: number; value: Buffer }
interface ApkLayout { start: number; cd: number; eocd: number; fileSize: number; eocdBytes: Buffer; fields: SigField[] }

async function readAt(file: Awaited<ReturnType<typeof open>>, position: number, length: number) {
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await file.read(buffer, 0, length, position);
  if (bytesRead !== length) throw new Error('short read');
  return buffer;
}

export async function parseApk(path: string): Promise<ApkLayout> {
  const file = await open(path, 'r');
  try {
    const fileSize = (await file.stat()).size;
    const tailLength = Math.min(fileSize, 65557);
    const tail = await readAt(file, fileSize - tailLength, tailLength);
    const at = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (at < 0) throw new Error('no EOCD');
    const eocd = fileSize - tailLength + at;
    const eocdBytes = tail.subarray(at);
    const cd = eocdBytes.readUInt32LE(16);
    if (cd < 32 || cd > eocd) throw new Error('bad central directory offset');
    const footer = await readAt(file, cd - 24, 24);
    if (!footer.subarray(8).equals(MAGIC)) throw new Error('no signing block');
    const size = Number(footer.readBigUInt64LE(0));
    const start = cd - size - 8;
    if (start < 0 || size < 24) throw new Error('bad signing block size');
    const body = await readAt(file, start + 8, size - 24);
    const fields: SigField[] = [];
    let position = 0;
    while (position < body.length) {
      if (position + 12 > body.length) throw new Error('bad field');
      const length = Number(body.readBigUInt64LE(position));
      if (length < 4 || position + 8 + length > body.length) throw new Error('bad field length');
      fields.push({ id: body.readUInt32LE(position + 8), value: Buffer.from(body.subarray(position + 12, position + 8 + length)) });
      position += 8 + length;
    }
    return { start, cd, eocd, fileSize, eocdBytes: Buffer.from(eocdBytes), fields };
  } finally {
    await file.close();
  }
}

function encodeFields(fields: SigField[]) {
  return Buffer.concat(fields.map(field => {
    const head = Buffer.alloc(12);
    head.writeBigUInt64LE(BigInt(field.value.length + 4), 0);
    head.writeUInt32LE(field.id, 8);
    return Buffer.concat([head, field.value]);
  }));
}

/** New signing block carrying `invite=CODE`, padded so the block length stays a multiple of 4096. */
export function buildBlock(layout: ApkLayout, code: string) {
  const fields = layout.fields.filter(field => field.id !== ID_INVITE && field.id !== ID_PAD);
  fields.push({ id: ID_INVITE, value: Buffer.from(`invite=${code}`, 'utf8') });
  const raw = encodeFields(fields).length + 8 + 8 + 16;
  const padding = (4096 - ((raw + 12) % 4096)) % 4096;
  fields.push({ id: ID_PAD, value: Buffer.alloc(padding) });
  const body = encodeFields(fields);
  const sizeField = Buffer.alloc(8);
  sizeField.writeBigUInt64LE(BigInt(body.length + 8 + 16));
  const block = Buffer.concat([sizeField, body, sizeField, MAGIC]);
  const eocd = Buffer.from(layout.eocdBytes);
  eocd.writeUInt32LE(layout.cd + block.length - (layout.cd - layout.start), 16);
  return { block, eocd };
}

@Injectable()
export class OwnlineAppDownloads {
  private readonly logger = new Logger(OwnlineAppDownloads.name);
  private readonly layouts = new Map<string, ApkLayout>();
  constructor(private readonly db: Database, @Optional() private readonly environment?: Environment) {}

  private get isDuplex() { return this.environment?.siteId === 'duplex'; }
  private get defaultDir() { return this.isDuplex ? DUPLEX_DOWNLOAD_DIR : OWNLINE_DOWNLOAD_DIR; }
  private get latestFilename() { return this.isDuplex ? DUPLEX_LATEST : OWNLINE_LATEST; }
  private get plainApkPath() { return this.isDuplex ? DUPLEX_PLAIN_APK_PATH : OWNLINE_PLAIN_APK_PATH; }
  private get brandPrefix() { return this.isDuplex ? 'NoonPing' : 'OwnLine'; }

  async serve(rawCode: unknown, response: Response, dir = this.defaultDir) {
    const code = typeof rawCode === 'string' ? rawCode.trim().toUpperCase() : '';
    try {
      if (!CODE_PATTERN.test(code)) return this.plain(response);
      const { rows } = await this.db.query('SELECT 1 FROM ownline_referral_codes WHERE code=$1', [code]);
      if (rows.length === 0) return this.plain(response);
      const real = await realpath(join(dir, this.latestFilename));
      const info = await stat(real);
      const key = `${real}:${info.mtimeMs}:${info.size}`;
      let layout = this.layouts.get(key);
      if (!layout) {
        layout = await parseApk(real);
        this.layouts.clear();
        this.layouts.set(key, layout);
      }
      const { block, eocd } = buildBlock(layout, code);
      const version = basename(real).replace(/^(?:NoonPing|OwnLine)-/i, '').replace(/\.apk$/i, '');
      response.status(200);
      response.setHeader('Content-Type', 'application/vnd.android.package-archive');
      response.setHeader('Content-Disposition', `attachment; filename="${this.brandPrefix}-${version.replace(/[^0-9A-Za-z._-]/g, '')}.apk"`);
      response.setHeader('Cache-Control', 'private, no-store');
      response.setHeader('Content-Length', String(layout.start + block.length + (layout.eocd - layout.cd) + eocd.length));
      await pipeline(createReadStream(real, { start: 0, end: layout.start - 1 }), response, { end: false });
      response.write(block);
      await pipeline(createReadStream(real, { start: layout.cd, end: layout.eocd - 1 }), response, { end: false });
      response.end(eocd);
    } catch (error) {
      this.logger.error(`invite download failed: ${error instanceof Error ? error.message : 'unknown'}`);
      if (!response.headersSent) this.plain(response);
      else response.destroy();
    }
  }

  private plain(response: Response) {
    response.setHeader('Cache-Control', 'private, no-store');
    response.redirect(302, this.plainApkPath);
  }
}

/** Public (no session): official host only, see officialOnlyPrefixes in scope.ts. */
@Controller('ownline/app')
export class OwnlineAppDownloadController {
  constructor(private readonly downloads: OwnlineAppDownloads) {}

  @Get('android.apk')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async android(@Query('invite') invite: unknown, @Res() response: Response) {
    await this.downloads.serve(invite, response);
  }
}
