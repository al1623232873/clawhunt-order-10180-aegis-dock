#!/usr/bin/env node
/**
 * ClawHunt AC5 Uniqueness & Manifest Fingerprint Tool (Cross-OS LF-Normalized)
 *
 * Generates or verifies `manifest_fingerprint.json` inside an order deliverable repo:
 *   1. Walks all deliverable files (excluding node_modules, .git, dist, __pycache__, .venv, eval_artifacts)
 *   2. Computes SHA-256 hash & byte size for every file (normalizing CRLF -> LF on text files so
 *      Windows `core.autocrlf=true` and Linux/macOS clones produce identical SHA-256 hashes)
 *   3. Verifies required top-level directories exist and are non-empty
 *   4. Verifies zero unresolved template placeholders (`{{...}}`, `TODO_PLACEHOLDER`, `lorem ipsum`)
 *   5. Verifies exact order_id / track / scene / difficulty metadata
 *   6. Cross-checks against optional `--registry <path>` of prior delivered orders to assert 0 hash overlap
 *
 * Usage:
 *   node check_uniqueness.mjs --root <repo_dir> --generate --order 10180 --track "B1 Visual Coding" --scene "网页游戏·太空射击" --difficulty "专家" --title "AegisDock 轨道模块拼装太空射击" [--manifest <rel_path>]
 *   node check_uniqueness.mjs --root <repo_dir> [--manifest <rel_path>] [--registry <prior_registry.json>]
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const EXCLUDED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.vite',
  '__pycache__',
  '.venv',
  'venv',
  '.pytest_cache',
  'artifacts',
  'eval_artifacts',
]);

const TEXT_EXTS = new Set([
  '.md', '.txt', '.json', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx',
  '.html', '.htm', '.css', '.scss', '.svg', '.py', '.yml', '.yaml',
  '.toml', '.csv', '.patch', '.sh', '.ps1', '.sql', '.xml', '.ini', '.cfg',
  '.sdf', '.obj', '.mtl', '.glsl', '.vert', '.frag',
]);

const TEXT_BASENAMES = new Set([
  '.gitignore',
  '.gitattributes',
  '.editorconfig',
  '.env.example',
  'Dockerfile',
  'Makefile',
  'LICENSE',
]);

const FORBIDDEN_PLACEHOLDERS = [
  /\{\{[A-Z0-9_]+\}\}/,
  /\blorem ipsum dolor\b/i,
  new RegExp('TODO_' + 'PLACEHOLDER'),
];

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq > 0) {
        args[token.slice(2, eq)] = token.slice(eq + 1);
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        args[token.slice(2)] = argv[++i];
      } else {
        args[token.slice(2)] = true;
      }
    }
  }
  return args;
}

function isTextFile(relPath) {
  const base = path.basename(relPath);
  if (TEXT_BASENAMES.has(base)) return true;
  const ext = path.extname(relPath).toLowerCase();
  return TEXT_EXTS.has(ext);
}

function normalizeLfBuffer(rawBuf) {
  // Replace CRLF (0x0D 0x0A) with LF (0x0A) cleanly on UTF-8 text files
  const text = rawBuf.toString('utf8');
  if (!text.includes('\r\n')) return rawBuf;
  return Buffer.from(text.replace(/\r\n/g, '\n'), 'utf8');
}

function sha256File(filePath, relPath) {
  const rawBuf = fs.readFileSync(filePath);
  const textMode = isTextFile(relPath);
  const normBuf = textMode ? normalizeLfBuffer(rawBuf) : rawBuf;
  return {
    sha256: crypto.createHash('sha256').update(normBuf).digest('hex'),
    bytes: normBuf.length,
    _rawSha256: crypto.createHash('sha256').update(rawBuf).digest('hex'),
  };
}

const REQUIRED_TOP_DIRS = [
  '01_prompt',
  '02_inputs',
  '03_reference_solution',
  '04_rubric_and_eval',
];

function cmpCodePoint(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function walkFiles(rootDir, manifestRelPosix) {
  const files = [];
  function walk(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => cmpCodePoint(a.name, b.name));
    for (const ent of entries) {
      if (EXCLUDED_DIRS.has(ent.name)) continue;
      const full = path.join(dir, ent.name);
      const rel = path.relative(rootDir, full).split(path.sep).join('/');
      if (ent.isDirectory()) {
        walk(full);
      } else if (ent.isFile()) {
        if (rel === manifestRelPosix) continue;
        files.push({ full, rel });
      }
    }
  }
  walk(rootDir);
  return files;
}

function detectManifestRel(rootDir, explicitRel) {
  if (explicitRel) return explicitRel.split(path.sep).join('/');
  for (const candidate of [
    '04_rubric_and_eval/manifest_fingerprint.json',
    '04_verifier/manifest_fingerprint.json',
    '04_acceptance/manifest_fingerprint.json',
    'manifest_fingerprint.json',
  ]) {
    const parent = path.join(rootDir, path.dirname(candidate));
    if (fs.existsSync(parent)) return candidate;
  }
  return 'manifest_fingerprint.json';
}

function computeBundleHash(inventoryMap, useRaw = false) {
  return crypto
    .createHash('sha256')
    .update(
      Object.entries(inventoryMap)
        .sort(([a], [b]) => cmpCodePoint(a, b))
        .map(([k, v]) => `${k}:${useRaw ? v._rawSha256 : v.sha256}`)
        .join('\n')
    )
    .digest('hex');
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const rootDir = path.resolve(args.root || process.cwd());
  const manifestRel = detectManifestRel(rootDir, args.manifest);
  const manifestAbs = path.join(rootDir, manifestRel);

  const files = walkFiles(rootDir, manifestRel);
  const inventoryWithRaw = {};
  const cleanInventory = {};
  const placeholderHits = [];

  for (const { full, rel } of files) {
    const info = sha256File(full, rel);
    inventoryWithRaw[rel] = info;
    cleanInventory[rel] = { sha256: info.sha256, bytes: info.bytes };
    if (isTextFile(rel) && info.bytes <= 2 * 1024 * 1024 && !rel.endsWith('check_uniqueness.mjs')) {
      const text = fs.readFileSync(full, 'utf8');
      for (const rx of FORBIDDEN_PLACEHOLDERS) {
        const m = text.match(rx);
        if (m) {
          placeholderHits.push({ file: rel, match: m[0] });
        }
      }
    }
  }

  const combinedHash = computeBundleHash(inventoryWithRaw, false);
  const combinedRawHash = computeBundleHash(inventoryWithRaw, true);

  if (args.generate) {
    const requiredMeta = ['order', 'track', 'scene', 'difficulty', 'title'];
    for (const key of requiredMeta) {
      if (!args[key]) {
        console.error(`Missing --${key} for --generate`);
        process.exit(2);
      }
    }
    const manifest = {
      schema_version: 'clawhunt-manifest-v1',
      hash_normalization: 'lf-text',
      order_id: String(args.order),
      track: String(args.track),
      scene: String(args.scene),
      difficulty: String(args.difficulty),
      title: String(args.title),
      generated_at_utc: new Date().toISOString(),
      file_count: Object.keys(cleanInventory).length,
      bundle_sha256: combinedHash,
      files: cleanInventory,
    };
    fs.mkdirSync(path.dirname(manifestAbs), { recursive: true });
    fs.writeFileSync(manifestAbs, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    console.log(
      JSON.stringify(
        {
          action: 'generated',
          manifest: manifestRel,
          hash_normalization: 'lf-text',
          file_count: manifest.file_count,
          bundle_sha256: combinedHash,
        },
        null,
        2
      )
    );
    return;
  }

  // Verify mode
  const checks = [];
  let manifest = null;
  let manifestParseError = null;
  if (!fs.existsSync(manifestAbs)) {
    checks.push({ id: 'manifest_exists', passed: false, detail: `Missing ${manifestRel}` });
  } else {
    checks.push({ id: 'manifest_exists', passed: true, detail: manifestRel });
    try {
      manifest = JSON.parse(fs.readFileSync(manifestAbs, 'utf8').replace(/^\uFEFF/, ''));
    } catch (err) {
      manifestParseError = err instanceof Error ? err.message : String(err);
    }
  }

  const isPlainObject = (v) => Boolean(v && typeof v === 'object' && !Array.isArray(v));
  const hex64Lower = /^[0-9a-f]{64}$/;
  const hex64Any = /^[0-9a-f]{64}$/i;

  if (manifestParseError || !isPlainObject(manifest)) {
    if (fs.existsSync(manifestAbs)) {
      checks.push({
        id: 'manifest_schema',
        passed: false,
        detail: manifestParseError ? `Invalid JSON: ${manifestParseError}` : 'Manifest root must be a plain JSON object',
      });
    }
  } else {
    const manifestSchemaErrors = [];
    if (manifest.schema_version !== 'clawhunt-manifest-v1') {
      manifestSchemaErrors.push(`Invalid schema_version: ${JSON.stringify(manifest.schema_version)}`);
    }
    if (manifest.hash_normalization !== 'lf-text') {
      manifestSchemaErrors.push(`Invalid hash_normalization: ${JSON.stringify(manifest.hash_normalization)}`);
    }
    if (typeof manifest.order_id !== 'string' || !/^\d+$/.test(manifest.order_id)) {
      manifestSchemaErrors.push(`Invalid order_id type/value: ${JSON.stringify(manifest.order_id)}`);
    }
    if (typeof manifest.file_count !== 'number' || !Number.isSafeInteger(manifest.file_count) || manifest.file_count < 0) {
      manifestSchemaErrors.push(`Invalid file_count type/value: ${JSON.stringify(manifest.file_count)}`);
    }
    if (typeof manifest.bundle_sha256 !== 'string' || !hex64Lower.test(manifest.bundle_sha256)) {
      manifestSchemaErrors.push(`Invalid bundle_sha256: ${JSON.stringify(manifest.bundle_sha256)}`);
    }
    if (!isPlainObject(manifest.files)) {
      manifestSchemaErrors.push('manifest.files must be a plain object');
    } else {
      for (const [rel, entry] of Object.entries(manifest.files)) {
        if (!isPlainObject(entry)) {
          manifestSchemaErrors.push(`manifest.files["${rel}"] must be a plain object`);
        } else {
          if (typeof entry.sha256 !== 'string' || !hex64Lower.test(entry.sha256)) {
            manifestSchemaErrors.push(`manifest.files["${rel}"].sha256 must be lowercase 64-hex`);
          }
          if (typeof entry.bytes !== 'number' || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0) {
            manifestSchemaErrors.push(`manifest.files["${rel}"].bytes must be a non-negative safe integer`);
          }
        }
      }
    }
    checks.push({
      id: 'manifest_schema',
      passed: manifestSchemaErrors.length === 0,
      detail: {
        schema_version: manifest.schema_version,
        hash_normalization: manifest.hash_normalization,
        errors: manifestSchemaErrors,
      },
    });

    const isLfNormalizedManifest = manifest.hash_normalization === 'lf-text';
    const orderValid = typeof manifest.order_id === 'string' && /^\d+$/.test(manifest.order_id);
    const expectedMatch =
      (!args.order || manifest.order_id === String(args.order)) &&
      (!args.track || manifest.track === String(args.track)) &&
      (!args.scene || manifest.scene === String(args.scene)) &&
      (!args.difficulty || manifest.difficulty === String(args.difficulty)) &&
      (!args.title || manifest.title === String(args.title));
    const metaOk = Boolean(
      orderValid &&
      typeof manifest.track === 'string' && manifest.track.length > 0 &&
      typeof manifest.scene === 'string' && manifest.scene.length > 0 &&
      typeof manifest.difficulty === 'string' && manifest.difficulty.length > 0 &&
      typeof manifest.title === 'string' && manifest.title.length > 0 &&
      expectedMatch,
    );
    checks.push({
      id: 'taxonomy_bound',
      passed: metaOk,
      detail: { order_id: manifest.order_id, track: manifest.track, scene: manifest.scene, difficulty: manifest.difficulty, title: manifest.title },
    });

    const missingOrEmptyDirs = [];
    for (const d of REQUIRED_TOP_DIRS) {
      const hasFile = Object.keys(inventoryWithRaw).some((rel) => rel.startsWith(`${d}/`));
      if (!hasFile) missingOrEmptyDirs.push(d);
    }
    checks.push({
      id: 'required_dirs_nonempty',
      passed: missingOrEmptyDirs.length === 0,
      detail: { required: REQUIRED_TOP_DIRS, missingOrEmptyDirs },
    });

    const missingFiles = [];
    const changedFiles = [];
    const byteMismatches = [];
    const extraFiles = [];
    const expectedFiles = isPlainObject(manifest.files) ? manifest.files : {};
    for (const [rel, exp] of Object.entries(expectedFiles)) {
      const actual = inventoryWithRaw[rel];
      if (!actual) {
        missingFiles.push(rel);
      } else if (!isPlainObject(exp)) {
        changedFiles.push(rel);
      } else {
        if (isLfNormalizedManifest) {
          if (actual.sha256 !== exp.sha256) changedFiles.push(rel);
        } else {
          if (actual.sha256 !== exp.sha256 && actual._rawSha256 !== exp.sha256) changedFiles.push(rel);
        }
        if (typeof exp.bytes !== 'number' || !Number.isSafeInteger(exp.bytes) || exp.bytes < 0 || actual.bytes !== exp.bytes) {
          byteMismatches.push({ file: rel, expected: exp.bytes ?? null, actual: actual.bytes });
        }
      }
    }
    for (const rel of Object.keys(inventoryWithRaw)) {
      if (!Object.prototype.hasOwnProperty.call(expectedFiles, rel)) extraFiles.push(rel);
    }

    const fileCountOk = typeof manifest.file_count === 'number' && Number.isSafeInteger(manifest.file_count) && manifest.file_count === Object.keys(inventoryWithRaw).length;
    const bundleOk = isLfNormalizedManifest
      ? manifest.bundle_sha256 === combinedHash
      : manifest.bundle_sha256 === combinedHash || manifest.bundle_sha256 === combinedRawHash;

    const integrityOk =
      manifestSchemaErrors.length === 0 &&
      fileCountOk &&
      missingFiles.length === 0 &&
      changedFiles.length === 0 &&
      byteMismatches.length === 0 &&
      extraFiles.length === 0 &&
      bundleOk;

    checks.push({
      id: 'sha256_integrity',
      passed: integrityOk,
      detail: {
        hash_normalization: manifest.hash_normalization || 'invalid',
        declared_file_count: manifest.file_count,
        file_count: Object.keys(inventoryWithRaw).length,
        missingFiles,
        changedFiles,
        byteMismatches,
        extraFiles,
      },
    });

    checks.push({
      id: 'no_placeholders',
      passed: placeholderHits.length === 0,
      detail: { hits: placeholderHits },
    });

    const hasRights = Boolean(inventoryWithRaw['LICENSES_AND_RIGHTS.md']);
    checks.push({
      id: 'rights_file_present',
      passed: hasRights,
      detail: hasRights ? 'LICENSES_AND_RIGHTS.md present' : 'Missing LICENSES_AND_RIGHTS.md',
    });

    // Cross-order dedup registry check
    const overlaps = [];
    const dedupExcludedPatterns = ['bytes <= 200', 'check_uniqueness.mjs', '.gitignore', '.gitattributes'];
    if (args.registry) {
      if (!fs.existsSync(args.registry)) {
        checks.push({
          id: 'zero_cross_order_overlap',
          passed: false,
          detail: { checked: false, error: `Registry file not found: ${args.registry}`, dedupExcludedPatterns, overlaps },
        });
      } else {
        let reg = null;
        let regParseError = null;
        try {
          reg = JSON.parse(fs.readFileSync(args.registry, 'utf8').replace(/^\uFEFF/, ''));
        } catch (err) {
          regParseError = err instanceof Error ? err.message : String(err);
        }
        if (regParseError || !isPlainObject(reg) || !Array.isArray(reg.orders)) {
          checks.push({
            id: 'zero_cross_order_overlap',
            passed: false,
            detail: { checked: false, error: regParseError || `Invalid registry schema (expected { orders: [...] }): ${args.registry}`, dedupExcludedPatterns, overlaps },
          });
        } else {
          const priorOrders = reg.orders;
          const schemaErrors = [];
          let priorScanned = 0;
          let selfSkipped = 0;
          const currentHashes = new Map();
          for (const [rel, info] of Object.entries(cleanInventory)) {
            if (
              info.bytes > 200 &&
              !rel.endsWith('check_uniqueness.mjs') &&
              !rel.endsWith('.gitignore') &&
              !rel.endsWith('.gitattributes')
            ) {
              currentHashes.set(info.sha256.toLowerCase(), rel);
            }
          }
          for (let idx = 0; idx < priorOrders.length; idx++) {
            const prev = priorOrders[idx];
            if (!isPlainObject(prev)) {
              schemaErrors.push(`orders[${idx}] is not a plain object`);
              continue;
            }
            const rawOrderId = prev.order_id;
            const validOrderIdType =
              (typeof rawOrderId === 'string' && /^\d+$/.test(rawOrderId)) ||
              (typeof rawOrderId === 'number' && Number.isSafeInteger(rawOrderId) && rawOrderId >= 0);
            if (!validOrderIdType) {
              schemaErrors.push(`orders[${idx}].order_id must be a digit string or non-negative integer`);
              continue;
            }
            const prevOrderId = String(rawOrderId);
            if (!isPlainObject(prev.hashes)) {
              schemaErrors.push(`orders[${idx}] (${prevOrderId}) missing valid hashes object`);
              continue;
            }
            const entries = Object.entries(prev.hashes);
            if (entries.length === 0) {
              schemaErrors.push(`orders[${idx}] (${prevOrderId}) has empty hashes object`);
              continue;
            }
            let recordBad = false;
            for (const [pRel, pHash] of entries) {
              if (!pRel || typeof pHash !== 'string' || !hex64Any.test(pHash)) {
                schemaErrors.push(`orders[${idx}] (${prevOrderId}) has invalid hash for "${pRel}"`);
                recordBad = true;
              }
            }
            if (recordBad) continue;
            if (prevOrderId === String(manifest.order_id)) {
              selfSkipped++;
              continue;
            }
            priorScanned++;
            for (const [pRel, pHash] of entries) {
              const normHash = pHash.toLowerCase();
              if (currentHashes.has(normHash)) {
                overlaps.push({ current_file: currentHashes.get(normHash), prior_order: prevOrderId, prior_file: pRel, sha256: normHash });
              }
            }
          }
          checks.push({
            id: 'zero_cross_order_overlap',
            passed: schemaErrors.length === 0 && overlaps.length === 0,
            detail: { checked: schemaErrors.length === 0, dedupExcludedPatterns, prior_orders_scanned: priorScanned, self_orders_skipped: selfSkipped, schemaErrors, overlaps },
          });
        }
      }
    } else {
      checks.push({
        id: 'zero_cross_order_overlap',
        passed: true,
        detail: { checked: false, status: 'not_run_no_registry', dedupExcludedPatterns, overlaps },
      });
    }
  }

  const allPassed = checks.every((c) => c.passed);
  console.log(JSON.stringify({ passed: allPassed, bundle_sha256: combinedHash, checks }, null, 2));
  process.exit(allPassed ? 0 : 1);
}

main();
