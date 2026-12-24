/**
 * Builds the GitHub Release body from the per-language release notes in docs/.
 *
 *   node scripts/release-body.mjs 1.8.8 > body.md
 *   gh release edit v1.8.8 --notes-file body.md
 *
 * The page shows docs/RELEASE-NOTES-vX.md (Traditional Chinese). Links and pictures become absolute, so the
 * language row and the images work outside the repository; the files must be on `ref` (default: main) first.
 * A hidden comment at the end gives the in-app update notice its highlights and notes link per language.
 * It stays at the end because app versions up to 1.8.7 show the first plain lines of the body.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const REPO = 'starfireqwq/lumina-drift';
const NOTES_SUFFIX = { 'zh-TW': '', 'zh-CN': '.zh-CN', 'en-US': '.en', 'ja-JP': '.ja' };
const HIGHLIGHT_COUNT = 3;

export function buildReleaseBody(version, ref = 'main', docsDir = fileURLToPath(new URL('../docs/', import.meta.url))) {
  const fileName = (locale) => `RELEASE-NOTES-v${version}${NOTES_SUFFIX[locale]}.md`;
  const read = (locale) => readFileSync(`${docsDir}/${fileName(locale)}`, 'utf8').replace(/\r\n/g, '\n');

  const localized = {};
  for (const locale of Object.keys(NOTES_SUFFIX)) {
    const highlights = read(locale)
      .split('\n')
      .filter((line) => line.startsWith('- '))
      .slice(0, HIGHLIGHT_COUNT)
      .map((line) => line.slice(2).replace(/\*\*/g, ''));
    localized[locale] = { url: `https://github.com/${REPO}/blob/${ref}/docs/${fileName(locale)}`, highlights };
  }

  const body = read('zh-TW')
    .replace(/(!\[[^\]]*\]\()(?!https?:|#)([^)]+\))/g, `$1https://raw.githubusercontent.com/${REPO}/${ref}/docs/$2`)
    .replace(/((?<!!)\[[^\]]*\]\()(?!https?:|#)([^)]+\))/g, `$1https://github.com/${REPO}/blob/${ref}/docs/$2`);
  // "--" could close the comment early
  const json = JSON.stringify(localized).replace(/--/g, '\\u002d\\u002d');
  return `${body.trimEnd()}\n\n<!-- lumina-update-notes ${json} -->\n`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [version, ref] = process.argv.slice(2);
  if (!version) {
    console.error('Usage: node scripts/release-body.mjs <version> [ref]');
    process.exit(1);
  }
  process.stdout.write(buildReleaseBody(version.replace(/^v/, ''), ref));
}
