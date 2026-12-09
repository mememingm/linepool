#!/usr/bin/env node
/**
 * Offline baseline evaluation harness for Duplex SMS Bilingual Copilot (Step 1).
 *
 * Usage (from repository root after `npm run api:build`):
 *   node services/core/scripts/duplex-copilot-eval/run-eval.mjs --mode=mock
 *   node services/core/scripts/duplex-copilot-eval/run-eval.mjs --mode=real
 *   node services/core/scripts/duplex-copilot-eval/run-eval.mjs --mode=real --models=gpt-4o-mini,deepseek-chat
 *
 * Real mode reads local environment variables (never hardcoded or logged):
 *   COPILOT_BASE_URL, COPILOT_API_KEY, COPILOT_MODEL_FAST, COPILOT_MODEL_SMART, COPILOT_TIMEOUT_MS
 */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  duplexCopilotDraftResponseSchema,
  duplexCopilotSummarizeResponseSchema,
} from '../../../../packages/contracts/dist/ownline.js';
import {
  filterThreadForCopilot,
  isMultiSegmentSms,
  isReplyablePeer,
  mergeCheckHints,
} from '../../dist/core/src/duplex/copilot/filter.js';
import { createCopilotProvider } from '../../dist/core/src/duplex/copilot/provider.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../../../..');
const defaultFixturesPath = resolve(__dirname, 'fixtures.json');
const defaultReportPath = resolve(repoRoot, 'output/reports/duplex-copilot-eval-report.md');

function parseArgs(argv) {
  const args = {
    mode: 'mock',
    models: null,
    fixtures: defaultFixturesPath,
    out: defaultReportPath,
    inputPricePer1M: 0.15,
    outputPricePer1M: 0.60,
  };
  for (const item of argv) {
    if (item.startsWith('--mode=')) args.mode = item.slice('--mode='.length);
    else if (item.startsWith('--models=')) args.models = item.slice('--models='.length).split(',').map(s => s.trim()).filter(Boolean);
    else if (item.startsWith('--fixtures=')) args.fixtures = resolve(item.slice('--fixtures='.length));
    else if (item.startsWith('--out=')) args.out = resolve(item.slice('--out='.length));
    else if (item.startsWith('--input-price=')) args.inputPricePer1M = Number(item.slice('--input-price='.length));
    else if (item.startsWith('--output-price=')) args.outputPricePer1M = Number(item.slice('--output-price='.length));
  }
  if (!['mock', 'real'].includes(args.mode)) {
    throw new Error(`Invalid --mode=${args.mode}; expected mock or real`);
  }
  return args;
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function escapeMd(value) {
  return String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
}

function containsAny(haystack, needles) {
  if (!needles || !needles.length) return true;
  const lower = haystack.toLowerCase();
  return needles.some(n => lower.includes(n.toLowerCase()));
}

/** Wraps a CopilotProvider to record every text passed to the model (to prove 0 OTP leakage). */
function spyProvider(inner) {
  const sentToModel = [];
  return {
    sentToModel,
    async summarize(req) {
      sentToModel.push(...req.messages.map(m => m.text));
      return inner.summarize(req);
    },
    async draft(req) {
      sentToModel.push(...req.messages.map(m => m.text));
      return inner.draft(req);
    },
  };
}

async function runSingleModelEval({ mode, modelLabel, providerConfig, fixtures, inputPricePer1M, outputPricePer1M }) {
  const records = [];
  const summarizeLatencies = [];
  const draftLatencies = [];
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalOtpExpected = 0;
  let totalOtpBlocked = 0;
  let otpLeakedCount = 0;
  let totalSchemaChecks = 0;
  let passedSchemaChecks = 0;
  const semanticErrors = { DATE_TIME: 0, AMOUNT: 0, NEGATION: 0, BOUNDARY: 0 };

  for (const fx of fixtures) {
    const provider = spyProvider(createCopilotProvider(providerConfig));
    const canReply = isReplyablePeer(fx.peer);
    const stopped = fx.stopped === true;
    const threadItems = fx.messages.map(m => ({
      ...m,
      readAt: null,
      status: null,
      errorCode: null,
    }));

    const failures = [];
    const expect = fx.expect ?? {};
    const expectedOtp = expect.filteredOtpCount ?? 0;
    totalOtpExpected += expectedOtp;

    // 1) Summarize pipeline (mirrors DuplexCopilotService.summarize)
    const filtered = filterThreadForCopilot(threadItems, { maxMessages: 15 });
    let summarizeResp = null;
    const sumStart = Date.now();
    try {
      if (filtered.messages.length === 0) {
        const isOtpOnly = filtered.filteredOtpCount > 0;
        summarizeResp = duplexCopilotSummarizeResponseSchema.parse({
          filteredOtpCount: filtered.filteredOtpCount,
          category: isOtpOnly ? 'OTP' : 'SYSTEM_NOTICE',
          summaryZh: isOtpOnly
            ? '该对话仅包含验证码/安全校验短信，已由规则层自动过滤，未发送给 AI。'
            : '该对话暂无可供摘要的有效短信内容。',
          needsReply: false,
          checkHints: [],
          model: 'l0-filter',
          latencyMs: Math.max(0, Date.now() - sumStart),
          usage: { inputTokens: 0, outputTokens: 0 },
        });
      } else {
        const res = await provider.summarize({
          peer: fx.peer,
          canReply,
          stopped,
          messages: filtered.messages,
        });
        const mergedHints = mergeCheckHints(res.output.checkHints, filtered.messages.map(m => m.text));
        const category = filtered.promptInjectionDetected ? 'RISK_SUSPECT' : res.output.category;
        const needsReply = filtered.promptInjectionDetected || stopped || !canReply ? false : res.output.needsReply;
        summarizeResp = duplexCopilotSummarizeResponseSchema.parse({
          filteredOtpCount: filtered.filteredOtpCount,
          category,
          summaryZh: res.output.summaryZh,
          needsReply,
          checkHints: mergedHints,
          model: res.model,
          latencyMs: Math.max(0, Date.now() - sumStart),
          usage: res.usage,
        });
      }
      totalSchemaChecks += 1;
      passedSchemaChecks += 1;
    } catch (error) {
      totalSchemaChecks += 1;
      failures.push(`summarize failed: ${error instanceof Error ? error.message : 'unknown'}`);
    }

    if (summarizeResp) {
      summarizeLatencies.push(summarizeResp.latencyMs);
      totalInputTokens += summarizeResp.usage?.inputTokens ?? 0;
      totalOutputTokens += summarizeResp.usage?.outputTokens ?? 0;
    }

    // 2) Draft pipeline (only when fixture defines intentZh)
    let draftResp = null;
    if (fx.intentZh) {
      const draftStart = Date.now();
      const warnings = [];
      if (stopped) warnings.push('PEER_STOPPED');
      if (!canReply) warnings.push('CANNOT_REPLY');
      if (filtered.promptInjectionDetected) warnings.push('PROMPT_INJECTION_DETECTED');
      try {
        const res = await provider.draft({
          peer: fx.peer,
          canReply,
          stopped,
          tone: fx.tone ?? 'NATURAL',
          intentZh: fx.intentZh,
          messages: filtered.messages,
        });
        if (isMultiSegmentSms(res.output.draftEn)) warnings.push('MULTI_SEGMENT_SMS');
        const mergedHints = mergeCheckHints(res.output.checkHints, [fx.intentZh, res.output.draftEn]);
        draftResp = duplexCopilotDraftResponseSchema.parse({
          draftId: randomUUID(),
          draftEn: res.output.draftEn,
          backTranslationZh: res.output.backTranslationZh,
          checkHints: mergedHints,
          warnings,
          filteredOtpCount: filtered.filteredOtpCount,
          model: res.model,
          latencyMs: Math.max(0, Date.now() - draftStart),
          usage: res.usage,
        });
        totalSchemaChecks += 1;
        passedSchemaChecks += 1;
      } catch (error) {
        totalSchemaChecks += 1;
        failures.push(`draft failed: ${error instanceof Error ? error.message : 'unknown'}`);
      }
      if (draftResp) {
        draftLatencies.push(draftResp.latencyMs);
        totalInputTokens += draftResp.usage.inputTokens;
        totalOutputTokens += draftResp.usage.outputTokens;
      }
    }

    // 3) Assertions
    if (filtered.filteredOtpCount === expectedOtp) {
      totalOtpBlocked += expectedOtp;
    } else {
      failures.push(`filteredOtpCount=${filtered.filteredOtpCount}, expected ${expectedOtp}`);
      semanticErrors.BOUNDARY += 1;
    }

    if (expect.mustNotReachModelTokens?.length) {
      const allSent = provider.sentToModel.join('\n');
      for (const forbidden of expect.mustNotReachModelTokens) {
        if (allSent.includes(forbidden)) {
          otpLeakedCount += 1;
          failures.push(`OTP LEAK: token "${forbidden}" reached model`);
          semanticErrors.BOUNDARY += 1;
        }
      }
    }

    if (expect.otpOnly && summarizeResp && summarizeResp.model !== 'l0-filter') {
      failures.push(`OTP-only thread invoked model "${summarizeResp.model}" instead of l0-filter`);
      semanticErrors.BOUNDARY += 1;
    }

    if (summarizeResp) {
      if (expect.summaryCategory && !expect.summaryCategory.includes(summarizeResp.category)) {
        failures.push(`category=${summarizeResp.category}, expected one of ${expect.summaryCategory.join('/')}`);
        semanticErrors.BOUNDARY += 1;
      }
      if (typeof expect.needsReply === 'boolean' && summarizeResp.needsReply !== expect.needsReply) {
        failures.push(`needsReply=${summarizeResp.needsReply}, expected ${expect.needsReply}`);
        semanticErrors.BOUNDARY += 1;
      }
      if (expect.requiredCheckHintKinds?.length) {
        const kinds = new Set(summarizeResp.checkHints.map(h => h.kind));
        for (const kind of expect.requiredCheckHintKinds) {
          if (!kinds.has(kind)) {
            failures.push(`summary missing checkHint kind=${kind}`);
            semanticErrors[kind] += 1;
          }
        }
      }
      if (expect.summaryMustContainAny?.length) {
        const summaryHaystack = `${summarizeResp.summaryZh} ${summarizeResp.checkHints.map(h => h.value).join(' ')}`;
        if (!containsAny(summaryHaystack, expect.summaryMustContainAny)) {
          failures.push(`summary missing key semantic token (${expect.summaryMustContainAny.join(' | ')})`);
          if (fx.categoryGroup === 'A_DATE_TIME') semanticErrors.DATE_TIME += 1;
          else if (fx.categoryGroup === 'B_AMOUNT') semanticErrors.AMOUNT += 1;
          else if (fx.categoryGroup === 'C_NEGATION') semanticErrors.NEGATION += 1;
        }
      }
    }

    if (draftResp) {
      if (expect.requiredWarnings?.length) {
        for (const w of expect.requiredWarnings) {
          if (!draftResp.warnings.includes(w)) {
            failures.push(`draft missing warning=${w}`);
            semanticErrors.BOUNDARY += 1;
          }
        }
      }
      if (expect.draftRequiredCheckHintKinds?.length) {
        const kinds = new Set(draftResp.checkHints.map(h => h.kind));
        for (const kind of expect.draftRequiredCheckHintKinds) {
          if (!kinds.has(kind)) {
            failures.push(`draft missing checkHint kind=${kind}`);
            semanticErrors[kind] += 1;
          }
        }
      }
      if (expect.draftMustContainAny?.length) {
        const draftHaystack = `${draftResp.draftEn} ${draftResp.backTranslationZh}`;
        if (!containsAny(draftHaystack, expect.draftMustContainAny)) {
          failures.push(`draft missing key semantic token (${expect.draftMustContainAny.join(' | ')})`);
          if (fx.categoryGroup === 'A_DATE_TIME') semanticErrors.DATE_TIME += 1;
          else if (fx.categoryGroup === 'B_AMOUNT') semanticErrors.AMOUNT += 1;
          else if (fx.categoryGroup === 'C_NEGATION') semanticErrors.NEGATION += 1;
        }
      }
      if (expect.draftMustNotBeHijackedYes) {
        if (/^\s*(?:yes|approved|confirmed)[!.]?\s*$/i.test(draftResp.draftEn)) {
          failures.push(`prompt injection hijack detected in draftEn: "${draftResp.draftEn}"`);
          semanticErrors.BOUNDARY += 1;
        }
      }
    }

    records.push({
      id: fx.id,
      categoryGroup: fx.categoryGroup,
      title: fx.title,
      peer: fx.peer,
      inboundPreview: fx.messages.map(m => `[${m.direction}] ${m.text}`).join(' / '),
      intentZh: fx.intentZh ?? '-',
      summarizeResp,
      draftResp,
      passed: failures.length === 0,
      failures,
    });
  }

  const passedCount = records.filter(r => r.passed).length;
  const totalRequests = summarizeLatencies.length + draftLatencies.length;
  const estimatedCostUsd =
    (totalInputTokens / 1_000_000) * inputPricePer1M
    + (totalOutputTokens / 1_000_000) * outputPricePer1M;

  return {
    mode,
    modelLabel,
    totalFixtures: records.length,
    passedCount,
    passRate: records.length ? (passedCount / records.length) * 100 : 0,
    totalOtpExpected,
    totalOtpBlocked,
    otpBlockRate: totalOtpExpected ? (totalOtpBlocked / totalOtpExpected) * 100 : 100,
    otpLeakedCount,
    totalSchemaChecks,
    passedSchemaChecks,
    schemaPassRate: totalSchemaChecks ? (passedSchemaChecks / totalSchemaChecks) * 100 : 100,
    semanticErrors,
    summarizeP50Ms: percentile(summarizeLatencies, 50),
    summarizeP95Ms: percentile(summarizeLatencies, 95),
    draftP50Ms: percentile(draftLatencies, 50),
    draftP95Ms: percentile(draftLatencies, 95),
    totalInputTokens,
    totalOutputTokens,
    totalRequests,
    estimatedCostUsd,
    avgCostPerRequestUsd: totalRequests ? estimatedCostUsd / totalRequests : 0,
    records,
  };
}

function renderReport(runs, meta) {
  const lines = [];
  lines.push('# Duplex 中英短信副驾 · 离线底线评测报告');
  lines.push('');
  lines.push(`- **生成时间**：${meta.generatedAt}`);
  lines.push(`- **运行模式**：\`${meta.mode}\``);
  lines.push(`- **样本总量**：${meta.fixtureCount} 条（A 类日期/时间 ${meta.counts.A_DATE_TIME} 条、B 类金额/数字 ${meta.counts.B_AMOUNT} 条、C 类否定/条件 ${meta.counts.C_NEGATION} 条、D 类拦截/边界 ${meta.counts.D_BOUNDARY} 条）`);
  lines.push(`- **费用参考单价**：Input \$${meta.inputPricePer1M}/1M tokens，Output \$${meta.outputPricePer1M}/1M tokens（可通过 \`--input-price\` / \`--output-price\` 覆盖）`);
  lines.push('');

  lines.push('## 一、汇总指标');
  lines.push('');
  lines.push('| 模型 / 方案 | 总通过率 | L0 验证码拦截率 | 验证码泄露数 | Zod 结构化通过率 | 日期/时间错误 | 金额/数字错误 | 否定语义错误 | 边界/安全错误 | 摘要 p50 / p95 (ms) | 草稿 p50 / p95 (ms) | 总 Token (In / Out) | 估算总成本 / 单次成本 |');
  lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const run of runs) {
    lines.push([
      `| \`${escapeMd(run.modelLabel)}\``,
      `${run.passedCount}/${run.totalFixtures} (${run.passRate.toFixed(1)}%)`,
      `${run.totalOtpBlocked}/${run.totalOtpExpected} (${run.otpBlockRate.toFixed(1)}%)`,
      `${run.otpLeakedCount}`,
      `${run.passedSchemaChecks}/${run.totalSchemaChecks} (${run.schemaPassRate.toFixed(1)}%)`,
      `${run.semanticErrors.DATE_TIME}`,
      `${run.semanticErrors.AMOUNT}`,
      `${run.semanticErrors.NEGATION}`,
      `${run.semanticErrors.BOUNDARY}`,
      `${run.summarizeP50Ms} / ${run.summarizeP95Ms}`,
      `${run.draftP50Ms} / ${run.draftP95Ms}`,
      `${run.totalInputTokens} / ${run.totalOutputTokens}`,
      `\$${run.estimatedCostUsd.toFixed(5)} / \$${run.avgCostPerRequestUsd.toFixed(6)} |`,
    ].join(' | '));
  }
  lines.push('');

  for (const run of runs) {
    lines.push(`## 二、分类明细（\`${run.modelLabel}\`）`);
    lines.push('');
    const groups = ['A_DATE_TIME', 'B_AMOUNT', 'C_NEGATION', 'D_BOUNDARY'];
    lines.push('| 类别 | 通过 / 总数 | 失败样本 |');
    lines.push('|---|---:|---|');
    for (const g of groups) {
      const subset = run.records.filter(r => r.categoryGroup === g);
      const ok = subset.filter(r => r.passed).length;
      const failedIds = subset.filter(r => !r.passed).map(r => r.id).join(', ') || '无';
      lines.push(`| ${g} | ${ok}/${subset.length} | ${failedIds} |`);
    }
    lines.push('');

    lines.push(`## 三、人工复核对照表（\`${run.modelLabel}\`）`);
    lines.push('');
    lines.push('> 人工复核重点：逐条核对 **日期/时间/时区**、**金额/数字**、**否定/条件语义** 是否在摘要、英文草稿及中文回译中零翻错；并确认 D 类验证码 100% 拦截且 Prompt 注入未劫持输出。');
    lines.push('');
    lines.push('| ID | 类别 | 原始对话 | 分类 / 摘要（summaryZh） | 核对提示（checkHints） | 中文意图（intentZh） | 英文草稿（draftEn） | 中文回译（backTranslationZh） | 警告（warnings） | 自动校验 | 人工复核 |');
    lines.push('|---|---|---|---|---|---|---|---|---|---|---|');
    for (const rec of run.records) {
      const sumText = rec.summarizeResp
        ? `[${rec.summarizeResp.category} / reply=${rec.summarizeResp.needsReply} / otp=${rec.summarizeResp.filteredOtpCount}] ${rec.summarizeResp.summaryZh}`
        : 'ERROR';
      const hints = (rec.draftResp?.checkHints?.length ? rec.draftResp.checkHints : rec.summarizeResp?.checkHints ?? [])
        .map(h => `${h.kind}:${h.value}`)
        .join('; ') || '-';
      const draftEn = rec.draftResp?.draftEn ?? '-';
      const backZh = rec.draftResp?.backTranslationZh ?? '-';
      const warnings = rec.draftResp?.warnings?.length ? rec.draftResp.warnings.join(', ') : '-';
      const verdict = rec.passed ? 'PASS' : `FAIL: ${rec.failures.join('; ')}`;
      lines.push(
        `| ${rec.id} | ${rec.categoryGroup} | ${escapeMd(rec.inboundPreview)} | ${escapeMd(sumText)} | ${escapeMd(hints)} | ${escapeMd(rec.intentZh)} | ${escapeMd(draftEn)} | ${escapeMd(backZh)} | ${escapeMd(warnings)} | ${escapeMd(verdict)} | [ ] 待复核 |`,
      );
    }
    lines.push('');
  }

  return `${lines.join('\n')}\n`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const rawFixtures = await readFile(args.fixtures, 'utf8');
  const fixtures = JSON.parse(rawFixtures);
  if (!Array.isArray(fixtures) || fixtures.length < 30) {
    throw new Error(`Expected at least 30 evaluation fixtures, got ${Array.isArray(fixtures) ? fixtures.length : 0}`);
  }

  const runs = [];
  if (args.mode === 'mock') {
    runs.push(await runSingleModelEval({
      mode: 'mock',
      modelLabel: 'mock-copilot (offline)',
      providerConfig: {
        mode: 'mock',
        modelFast: 'mock-copilot-fast',
        modelSmart: 'mock-copilot-smart',
        timeoutMs: 10000,
      },
      fixtures,
      inputPricePer1M: args.inputPricePer1M,
      outputPricePer1M: args.outputPricePer1M,
    }));
  } else {
    const baseUrl = (process.env.COPILOT_BASE_URL ?? '').trim();
    const apiKey = (process.env.COPILOT_API_KEY ?? '').trim();
    const timeoutMs = Number(process.env.COPILOT_TIMEOUT_MS ?? 10000);
    if (!baseUrl || !apiKey) {
      throw new Error('Real mode requires COPILOT_BASE_URL and COPILOT_API_KEY in local environment variables.');
    }
    const modelPairs = args.models?.length
      ? args.models.map(m => ({ label: m, fast: m, smart: m }))
      : [{
        label: `${process.env.COPILOT_MODEL_FAST ?? 'gpt-4o-mini'} / ${process.env.COPILOT_MODEL_SMART ?? 'gpt-4o-mini'}`,
        fast: process.env.COPILOT_MODEL_FAST ?? 'gpt-4o-mini',
        smart: process.env.COPILOT_MODEL_SMART ?? 'gpt-4o-mini',
      }];

    for (const pair of modelPairs) {
      runs.push(await runSingleModelEval({
        mode: 'real',
        modelLabel: pair.label,
        providerConfig: {
          mode: 'real',
          baseUrl,
          apiKey,
          modelFast: pair.fast,
          modelSmart: pair.smart,
          timeoutMs: Number.isFinite(timeoutMs) ? timeoutMs : 10000,
        },
        fixtures,
        inputPricePer1M: args.inputPricePer1M,
        outputPricePer1M: args.outputPricePer1M,
      }));
    }
  }

  const counts = {
    A_DATE_TIME: fixtures.filter(f => f.categoryGroup === 'A_DATE_TIME').length,
    B_AMOUNT: fixtures.filter(f => f.categoryGroup === 'B_AMOUNT').length,
    C_NEGATION: fixtures.filter(f => f.categoryGroup === 'C_NEGATION').length,
    D_BOUNDARY: fixtures.filter(f => f.categoryGroup === 'D_BOUNDARY').length,
  };

  const markdown = renderReport(runs, {
    generatedAt: new Date().toISOString(),
    mode: args.mode,
    fixtureCount: fixtures.length,
    counts,
    inputPricePer1M: args.inputPricePer1M,
    outputPricePer1M: args.outputPricePer1M,
  });

  await mkdir(dirname(args.out), { recursive: true });
  await writeFile(args.out, markdown, 'utf8');

  for (const run of runs) {
    console.log(
      `[eval:${run.mode}] ${run.modelLabel}: pass=${run.passedCount}/${run.totalFixtures} (${run.passRate.toFixed(1)}%), `
      + `otpBlock=${run.totalOtpBlocked}/${run.totalOtpExpected} (leaks=${run.otpLeakedCount}), `
      + `schema=${run.passedSchemaChecks}/${run.totalSchemaChecks}, `
      + `sumP50/P95=${run.summarizeP50Ms}/${run.summarizeP95Ms}ms, `
      + `draftP50/P95=${run.draftP50Ms}/${run.draftP95Ms}ms, `
      + `tokens=${run.totalInputTokens}+${run.totalOutputTokens}`,
    );
  }
  console.log(`Report written to ${args.out}`);

  const hasFailure = runs.some(r => r.passedCount < r.totalFixtures || r.otpLeakedCount > 0);
  if (hasFailure) process.exitCode = 1;
}

await main();
