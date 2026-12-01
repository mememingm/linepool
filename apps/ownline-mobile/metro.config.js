// Metro: also bundle the shared contracts package from the monorepo without joining the root workspaces.
const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const projectRoot = __dirname;
const contracts = path.resolve(projectRoot, '../../packages/contracts');
const config = getDefaultConfig(projectRoot);

config.watchFolders = [contracts];
config.resolver.extraNodeModules = { '@linepool/contracts': contracts };
// Imports made from inside contracts (zod) resolve from this app, so both share one zod copy and Metro never
// reaches into the root workspace's node_modules.
const appOrigin = path.join(projectRoot, 'package.json');
config.resolver.resolveRequest = (context, moduleName, platform) => {
  const fromContracts = context.originModulePath.startsWith(contracts + path.sep);
  const bare = !moduleName.startsWith('.') && !path.isAbsolute(moduleName);
  const next = fromContracts && bare ? { ...context, originModulePath: appOrigin } : context;
  return context.resolveRequest(next, moduleName, platform);
};

module.exports = config;
