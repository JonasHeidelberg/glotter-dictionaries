# glotter-dictionaries

The modified hunspell dictionaries used by [Glotter](https://glotter.jonasbinding.de),
a multilingual word-finding game, and how they were made. They are published
here to meet the source requirements of their licences (GPL for German, LGPL
for Swedish). Each dictionary stays under its original licence; see below.

## What's here

| Path | What it is |
|---|---|
| `raw-downloaded/` | The upstream `.aff`/`.dic` files, unchanged, as downloaded from the [LibreOffice dictionaries repository](https://github.com/LibreOffice/dictionaries) (the `.txt` suffix is from the browser download). |
| `intermediate/` | The filtered `.aff`/`.dic` that `tools/build-dictionary.js --keep-intermediate` produces: ordinary hunspell files, readable by any hunspell tool. |
| `hunspell-<lang>.json` | What the game loads: the filtered dictionary, expanded through its affix rules and converted to JSON. |
| `tools/build-dictionary.js` | The script that turns `raw-downloaded/` into the other two. |
| `licenses/` | The upstream licence files and copyright notices. |

| Language | Upstream | Authors | Licence |
|---|---|---|---|
| German | [`de/de_DE_frami`](https://github.com/LibreOffice/dictionaries/tree/master/de) | Björn Jacke (igerman98), Franz Michael Baumann | GNU GPL version 2 or version 3 |
| Swedish | [`sv_SE/dictionaries/sv_SE`](https://github.com/LibreOffice/dictionaries/tree/master/sv_SE) | © 2003–2019 Göran Andersson | GNU LGPL version 3 |
| English | [`en/en_US`](https://github.com/LibreOffice/dictionaries/tree/master/en) | SCOWL (Kevin Atkinson) and others; see `licenses/README_en_US.txt` | Permissive (BSD/MIT-style notices), no copyleft |

## What was changed

Glotter is played on a 9×9 board with letter tiles, so `tools/build-dictionary.js`:

1. drops the compound rules from the `.aff`, because the JavaScript hunspell
   implementation mis-parses some of them and then accepts non-words
2. keeps only `.dic` stems spelled with the language's own letters
   (`a-z` for English, plus `åäö` for Swedish, plus `äöüß` and a capital first
   letter for German nouns), which also drops most names and abbreviations
3. rewrites the `.dic` word count on line 1
4. expands every stem through the affix rules with
   [hunspell-spellchecker](https://github.com/JonasHeidelberg/hunspell-spellchecker)
   (Apache 2.0)
5. drops expanded forms shorter than 2 or longer than 9 letters
6. writes `hunspell-<lang>.json`

All three dictionaries were last rebuilt this way on 2026-11-28.

## Rebuilding

`tools/build-dictionary.js` is a copy of the script in Glotter's own
repository, where it runs from the repository root with hunspell-spellchecker
checked out next to it:

```
git clone https://github.com/JonasHeidelberg/hunspell-spellchecker
node tools/build-dictionary.js de sv en --keep-intermediate
```

It reads from `dics/raw-downloaded/` and writes to `dics/`, so run it from a
folder where this repository is checked out as `dics/`.

## Licences

- `hunspell-de.json`, `intermediate/de.*` and `raw-downloaded/de_DE_frami.*`:
  GNU GPL version 2 or version 3, at your option (`licenses/COPYING_GPLv2`,
  `licenses/COPYING_GPLv3`, `licenses/README_de_DE_frami.txt`).
- `hunspell-sv.json`, `intermediate/sv.*` and `raw-downloaded/sv_SE.*`:
  GNU LGPL version 3 (`licenses/LICENSE_sv_SE.txt`, `licenses/COPYING_LGPLv3`,
  which builds on `licenses/COPYING_GPLv3`).
- `hunspell-en.json`, `intermediate/en.*` and `raw-downloaded/en_US.*`: the
  licences and copyright notices in `licenses/README_en_US.txt`.
- `tools/build-dictionary.js`: © 2026 Jonas Binding, MIT licence.
