const fs = require('node:fs');
const path = require('node:path');
const { builtinModules } = require('node:module');
const root = path.resolve(__dirname, '..');
const forbidden = /DATABASE_URL|neon\.tech|OPENAI_API_KEY|sk-proj-[A-Za-z0-9_-]+|postgres(?:ql)?:\/\/|require\s*\(\s*['"](?:pg|openai|dotenv)(?:\/[^'"]*)?['"]/i;
const badName = /^(?:\.env(?:\..*)?|user_data|chrome_profile.*|cookies(?:\..*)?|credential\.bin|test|tests|fixtures|\.git)$/i;

function files(directory, artifact = false) {
  const output = [];
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error('SECURITY_SYMLINK');
    if (artifact && badName.test(entry.name)) throw new Error(`SECURITY_FORBIDDEN_PATH:${path.relative(directory, absolute)}`);
    if (entry.isDirectory()) output.push(...files(absolute, artifact)); else output.push(absolute);
  }
  return output;
}
function scanSource(directory) {
  let count = 0;
  for (const file of files(directory)) {
    if (!/\.(?:js|json|html|css)$/.test(file)) continue;
    const source = fs.readFileSync(file, 'utf8');
    if (forbidden.test(source)) throw new Error(`SECURITY_FORBIDDEN_CONTENT:${path.relative(root,file)}`);
    if (/\.(?:js)$/.test(file)) {
      for (const match of source.matchAll(/require\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) {
        const name = match[1];
        if (name.startsWith('.')) {
          const target = path.resolve(path.dirname(file), name);
          if (!target.startsWith(path.resolve(directory) + path.sep)) throw new Error(`SECURITY_IMPORT_ESCAPE:${path.relative(root,file)}`);
          if (![target,target+'.js',target+'.json',path.join(target,'index.js')].some(p=>fs.existsSync(p))) throw new Error('SECURITY_IMPORT_MISSING');
        } else if (!builtinModules.includes(name.replace(/^node:/,'')) && !['electron','puppeteer','puppeteer-extra','puppeteer-extra-plugin-stealth','socket.io-client'].includes(name)) throw new Error(`SECURITY_IMPORT_NOT_ALLOWED:${name}`);
      }
      if (/require\s*\(\s*(?!['"])/.test(source)) throw new Error(`SECURITY_DYNAMIC_IMPORT:${path.relative(root,file)}`);
    }
    count++;
  }
  return count;
}
function scanArtifact(directory) {
  const tree = files(directory, true);
  for (const file of tree) {
    if (/(?:^|[\\/])node_modules[\\/](?:pg|pg-pool|pg-protocol|openai|dotenv)(?:[\\/]|$)/i.test(file)) throw new Error('SECURITY_FORBIDDEN_DEPENDENCY');
    if (/\.(?:js|json|html|css|txt|map|yml|yaml|md|pem|key|sql)$/.test(file) && forbidden.test(fs.readFileSync(file,'utf8'))) throw new Error(`SECURITY_ARTIFACT_CONTENT:${path.relative(directory,file)}`);
  }
  return tree.length;
}
function scanProductionGraph() {
  const visited = new Set();
  function visit(manifest, directory) {
    for (const name of Object.keys(manifest.dependencies || {})) {
      if (/^(?:pg(?:-.*)?|openai|dotenv)$/.test(name)) throw new Error('SECURITY_FORBIDDEN_DEPENDENCY');
      let current = directory, target;
      while (current.startsWith(root)) {
        const proposed = path.join(current, 'node_modules', name, 'package.json');
        if (fs.existsSync(proposed)) { target = proposed; break; }
        const parent = path.dirname(current); if (parent === current) break; current = parent;
      }
      if (!target) throw new Error(`SECURITY_DEPENDENCY_MISSING:${name}`);
      if (visited.has(target)) continue;
      visited.add(target); visit(JSON.parse(fs.readFileSync(target,'utf8')),path.dirname(target));
    }
  }
  visit(JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8')),root);
  return visited.size;
}
if (require.main === module) {
  try {
    const count = scanSource(path.join(root,'src'));
    console.log(`Production dependency graph verified: ${scanProductionGraph()} packages`);
    const artifact = process.argv[2];
    if (artifact) console.log(`Artifact files verified: ${scanArtifact(path.resolve(artifact))}`);
    console.log(`Application source verified: ${count} files. ${artifact ? '' : 'Artifact scan not performed.'}`);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { scanSource, scanArtifact, scanProductionGraph };
