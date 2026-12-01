#!/usr/bin/env node
/**
 * build-dictionary.js — turn an upstream hunspell dictionary into one Glotter
 * can use.
 *
 *   node tools/build-dictionary.js en
 *   node tools/build-dictionary.js en --dry-run
 *   node tools/build-dictionary.js en --keep-intermediate
 *
 * Pipeline, per language:
 *   1. read the upstream .aff and .dic from dics/, where they have been
 *      downloaded by hand from LibreOffice's dictionary repo (see "Sources"
 *      below), and decode them using the .aff's SET encoding
 *   2. filter the .aff  — drop compound rules (see below)
 *   3. filter the .dic  — keep only stems that could actually be played
 *   4. rewrite the .dic word count, which hunspell requires on line 1
 *   5. parse both in memory with hunspell-spellchecker's lib, which expands
 *      every stem through its affix rules into dictionaryTable
 *   6. drop expanded forms that are too long or too short to play — affixes
 *      push many forms of a 9-letter-or-shorter stem past the board's length
 *   7. write dics/hunspell-<code>.json, which webpack copies to assets/ at
 *      build time
 *
 * Why drop compound rules: the js hunspell implementation we use
 * (funkwerk/hunspell-spellchecker) mis-parses some COMPOUNDRULE patterns and
 * then accepts words that aren't words. Working out how to support them
 * properly is a separate investigation (see research/enumeration/). Dropping
 * the rules costs us legitimate compounds, but never invents any.
 *
 * Why filter the .dic at all: a stem that can't be spelled from board tiles
 * is dead weight in a file the player has to download. For English that
 * removes proper nouns, abbreviations and anything with an apostrophe or
 * accent in one rule — "exclude anything outside a-z".
 *
 * Step 3 filters *stems*; step 6 then filters the expanded surface forms, but
 * only by length. A clean stem can still expand to a form with an apostrophe
 * (dog -> dog's); those are harmless, since they can never be built on the
 * board.
 *
 * Sources: git.libreoffice.org now answers scripted requests with a
 * compute-heavy browser challenge instead of the file, so this script no
 * longer downloads anything. If a file is missing, the error lists each
 * upstream URL and where to save it in dics/ (e.g. de_DE_frami.aff.txt; a
 * plain de_DE_frami.aff works too). Gitiles' "txt" download is base64;
 * both base64 and raw copies are accepted.
 *
 * Encoding: de_DE_frami is ISO8859-1, so the sources are decoded per the
 * .aff's SET line into JS strings before parsing. The SET line is rewritten
 * to UTF-8 so the --keep-intermediate files (written as UTF-8) stay truthful.
 */

const fs = require('fs').promises;
const path = require('path');
const Spellchecker = require(path.join(__dirname, '..', 'hunspell-spellchecker', 'lib'));

const REPO = 'https://git.libreoffice.org/dictionaries/+/refs/heads/master';

/** Where the hand-downloaded upstream files live. */
const SOURCE_DIR = 'dics/raw-downloaded';

/**
 * The board is 9x9, so a word longer than 9 letters can never be placed in a
 * line — it is unplayable however many tiles the game deals.
 */
const MAX_PLAYABLE_LENGTH = 9;

/** Words of one letter are excluded by the game's own minimum word length. */
const MIN_PLAYABLE_LENGTH = 2;

const LANGUAGES = {
  en: {
    label: 'English',
    // SCOWL size 60, maintained by Kevin Atkinson, permissive BSD-style
    // licence. Same repo the German and Swedish dictionaries came from.
    base: `${REPO}/en/en_US`,
    file: 'en_US',
    // English tiles are plain a-z: no umlauts, no apostrophes, no accents.
    // This is also what removes proper nouns and most abbreviations, since
    // both carry uppercase.
    playable: /^[a-z]+$/,
  },
  sv: {
    label: 'Swedish',
    base: `${REPO}/sv_SE/dictionaries/sv_SE`,
    file: 'sv_SE',
    playable: /^[a-zåäö]+$/,
  },
  de: {
    label: 'German',
    base: `${REPO}/de/de_DE_frami`,
    file: 'de_DE_frami',
    playable: /^[A-Za-zÄÖÜäöüß][a-zäöüß]+$/,
  },
};

function parseArgs() {
  const args = process.argv.slice(2);
  const codes = args.filter(a => !a.startsWith('--'));
  return {
    codes,
    dryRun: args.includes('--dry-run'),
    keepIntermediate: args.includes('--keep-intermediate'),
  };
}

/**
 * Find the local copy of `<file>.<ext>`, accepting the `.txt` suffix a
 * browser download tends to add. Returns null if neither exists.
 */
async function findSource(file, ext) {
  for (const candidate of [`${file}.${ext}.txt`, `${file}.${ext}`]) {
    const p = path.join(SOURCE_DIR, candidate);
    try {
      await fs.access(p);
      return p;
    } catch {
      // try the next spelling
    }
  }
  return null;
}

/**
 * Read a source file's bytes. Gitiles' ?format=TEXT download is base64; a
 * real .aff/.dic always contains characters outside the base64 alphabet
 * (spaces, '#'), so a file made only of base64 characters is decoded.
 */
async function readSourceBytes(p) {
  const raw = await fs.readFile(p);
  const ascii = raw.toString('latin1');
  if (/^[A-Za-z0-9+/=\r\n]+$/.test(ascii)) {
    return Buffer.from(ascii.replace(/\r?\n/g, ''), 'base64');
  }
  return raw;
}

/** The encoding named by the .aff's SET line (ASCII, so readable pre-decode). */
function affEncoding(affBytes) {
  const match = affBytes.toString('latin1').match(/^SET\s+(\S+)/m);
  return match ? match[1] : 'UTF-8';
}

function decode(bytes, encoding) {
  // TextDecoder knows ISO-8859-x by WHATWG labels such as "iso-8859-1".
  const label = encoding.toLowerCase().replace(/^iso8859/, 'iso-8859');
  try {
    return new TextDecoder(label, { fatal: true }).decode(bytes);
  } catch (err) {
    throw new Error(`Could not decode source as ${encoding} (the .aff's SET line): ${err.message}`);
  }
}

async function loadSources(lang) {
  const [affPath, dicPath] = await Promise.all([findSource(lang.file, 'aff'), findSource(lang.file, 'dic')]);
  const missing = [['aff', affPath], ['dic', dicPath]].filter(([, p]) => !p).map(([ext]) => ext);
  if (missing.length > 0) {
    const lines = missing.map(ext =>
      `  ${lang.base}.${ext}?format=TEXT\n    -> save as ${path.join(SOURCE_DIR, `${lang.file}.${ext}.txt`)}`);
    throw new Error(
      `Missing upstream ${lang.label} dictionary file(s) in ${SOURCE_DIR}/.\n` +
      `git.libreoffice.org blocks scripted downloads, so open these in a browser ` +
      `and save them:\n${lines.join('\n')}`,
    );
  }

  const [affBytes, dicBytes] = await Promise.all([readSourceBytes(affPath), readSourceBytes(dicPath)]);
  const encoding = affEncoding(affBytes);
  return {
    affPath,
    dicPath,
    encoding,
    affRaw: decode(affBytes, encoding),
    dicRaw: decode(dicBytes, encoding),
  };
}

/**
 * Drop every COMPOUNDRULE line, including the count line that introduces
 * them — leaving the count behind would declare more rules than follow.
 */
function filterAff(text) {
  const lines = text.split(/\r?\n/);
  const kept = lines
    .filter(line => !line.startsWith('COMPOUNDRULE'))
    .filter(line => !line.startsWith('PFX m')) // only needed for German - when we add more languages, need to check that this doesn't bite us there. For sv and en it is fine, they don't use this rule.
    // The output is written as UTF-8 whatever the source encoding was.
    .map(line => (/^SET\s/.test(line) ? 'SET UTF-8' : line));
  return { text: kept.join('\n'), dropped: lines.length - kept.length };
}

/**
 * Keep only entries whose stem could appear on the board.
 *
 * A .dic line is `stem`, `stem/FLAGS`, or either of those followed by
 * whitespace-separated morphological fields, so the stem is everything
 * before the first slash or whitespace.
 */
function filterDic(text, playable) {
  const lines = text.split(/\r?\n/);
  lines.shift(); // upstream word count; recomputed below

  const stats = { total: 0, kept: 0, unplayable: 0, tooShort: 0, tooLong: 0 };
  const kept = [];

  for (const line of lines) {
    if (line.trim() === '') continue;
    stats.total++;

    const stem = line.split(/[\s/]/)[0];
    if (!playable.test(stem)) { stats.unplayable++; continue; }
    if (stem.length < MIN_PLAYABLE_LENGTH) { stats.tooShort++; continue; }
    if (stem.length > MAX_PLAYABLE_LENGTH) { stats.tooLong++; continue; }

    kept.push(line);
    stats.kept++;
  }

  return { text: [kept.length, ...kept].join('\n'), stats };
}

/**
 * Drop surface forms the board can't hold. dictionaryTable maps each form
 * (stems and affix-generated forms alike) to its rule-code lists; the game
 * looks words up only by key, so removing a key just means "not a word".
 */
function filterExpanded(dict) {
  const table = dict.dictionaryTable;
  const stats = { total: 0, kept: 0, tooShort: 0, tooLong: 0 };
  for (const word of Object.keys(table)) {
    stats.total++;
    if (word.length < MIN_PLAYABLE_LENGTH) { stats.tooShort++; delete table[word]; continue; }
    if (word.length > MAX_PLAYABLE_LENGTH) { stats.tooLong++; delete table[word]; continue; }
    stats.kept++;
  }
  return stats;
}

/** JSON.stringify drops RegExps (the affix rules); the lib's reviver restores this shape. */
function regexpReplacer(key, value) {
  if (value instanceof RegExp) return { $type: 'RegExp', source: value.source, flags: value.flags };
  return value;
}

function percent(part, whole) {
  return whole === 0 ? '0.0' : ((part / whole) * 100).toFixed(1);
}

async function build(code, options) {
  const lang = LANGUAGES[code];
  if (!lang) throw new Error(`Unknown language "${code}". Known: ${Object.keys(LANGUAGES).join(', ')}`);

  console.log(`\n=== ${lang.label} (${code}) ===`);
  console.log(`upstream: ${lang.base}.{aff,dic}`);

  const { affPath, dicPath, encoding, affRaw, dicRaw } = await loadSources(lang);
  console.log(`source: ${affPath}, ${dicPath} (${encoding})`);

  const aff = filterAff(affRaw);
  const dic = filterDic(dicRaw, lang.playable);

  console.log(`aff: dropped ${aff.dropped} compound-rule line(s)`);
  console.log(
    `dic: kept ${dic.stats.kept}/${dic.stats.total} stems (${percent(dic.stats.kept, dic.stats.total)}%) — ` +
    `dropped ${dic.stats.unplayable} unplayable, ${dic.stats.tooShort} too short, ${dic.stats.tooLong} longer than ${MAX_PLAYABLE_LENGTH}`,
  );

  if (dic.stats.kept === 0) {
    throw new Error(`No stems survived filtering for ${code} — check the playable-character pattern.`);
  }

  console.log('expanding affix rules …');
  const dict = new Spellchecker().parse({ aff: aff.text, dic: dic.text });
  const expanded = filterExpanded(dict);
  console.log(
    `expanded: kept ${expanded.kept}/${expanded.total} forms (${percent(expanded.kept, expanded.total)}%) — ` +
    `dropped ${expanded.tooShort} too short, ${expanded.tooLong} longer than ${MAX_PLAYABLE_LENGTH}`,
  );

  if (options.dryRun) {
    console.log('[dry-run] nothing written');
    return;
  }

  await fs.mkdir('dics', { recursive: true });

  if (options.keepIntermediate) {
    // The filtered sources as fed to the parser, for debugging the filters.
    const intermediateDir = path.join('dics', 'intermediate');
    await fs.mkdir(intermediateDir, { recursive: true });
    await fs.writeFile(path.join(intermediateDir, `${code}.aff`), aff.text);
    await fs.writeFile(path.join(intermediateDir, `${code}.dic`), dic.text);
    console.log(`wrote ${intermediateDir}/${code}.{aff,dic}`);
  }

  const target = path.join('dics', `hunspell-${code}.json`);
  await fs.writeFile(target, JSON.stringify(dict, regexpReplacer));
  const { size } = await fs.stat(target);
  console.log(`wrote ${target} (${(size / 1024 / 1024).toFixed(1)} MB)`);
}

(async () => {
  const options = parseArgs();
  if (options.codes.length === 0) {
    console.error(`Usage: node tools/build-dictionary.js <code…> [--dry-run] [--keep-intermediate]`);
    console.error(`Known languages: ${Object.keys(LANGUAGES).join(', ')}`);
    process.exit(1);
  }

  try {
    for (const code of options.codes) await build(code, options);
    console.log('\nDone.');
  } catch (err) {
    console.error('\nError:', err.message || err);
    process.exit(1);
  }
})();
