# png-squeeze-01-run-20261127

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Node](https://img.shields.io/badge/Node-22-green.svg)](https://nodejs.org/)
[![make.fun](https://img.shields.io/badge/make.fun-png--squeeze--01-blue.svg)](https://make.fun/bounty/png-squeeze-01-run-20261127)

Squeeze 1280x720 RGBA screenshots into the smallest lossless PNG, for the
[make.fun bounty](https://make.fun/bounty/png-squeeze-01-run-20261127).

## How it works

`main.ts` (Node 22, standard library only) reads each instance from
`/input/<id>/image.png` and writes `/output/<id>/image.png`:

1. **Decode** the stored PNG to RGBA with a small from-scratch PNG reader
   (bit depth 8, colour types 0/2/3/4/6, all five scanline filters).
2. **Reduce the colour type to the theme**, exactly and losslessly:
   - at most 256 distinct colours → palette (colour type 3) with `tRNS`,
   - grey with one transparent grey value → grey (type 0) with `tRNS`,
   - grey and opaque → grey (type 0); grey with alpha → grey+alpha (type 4),
   - one transparent RGB value → RGB (type 2) with `tRNS`,
   - opaque → RGB (type 2); otherwise RGBA (type 6).
3. **Filter search**: try seven whole-image filterings — the five fixed PNG
   filters plus per-row minimum-entropy and minimum-absolute-difference
   picks — and keep the smallest `zlib` level-9 stream. A single fixed
   filter usually wins on screenshots because it keeps repeated rows
   byte-identical, so the LZ77 window matches across rows.
4. **Write** a strict PNG: only `IHDR`/`PLTE`/`tRNS`/`IDAT`/`IEND`, one
   `IDAT` holding one zlib stream, correct CRCs, bit depth 8, not interlaced.

The program is deterministic: every choice is a fixed function of the input
bytes, so two runs write identical files. It reads no clock and no
environment besides `MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR` (defaults
`/input` and `/output`, as the kit's starter does).

## Local run

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=../png-squeeze-01-run-20261127-kit/png-squeeze-01-run-20261127-kit/practice/input \
MAKEFUN_OUTPUT_DIR=out node main.ts
```

## License

MIT — see `LICENSE`.

## Practice-set result

Scored with the kit's own scorer on the published practice set
(`program/scorer/score.ts`), local run 2026-11-28, Node v24.22.1:

| instance | theme | bytes | points |
|----------|-------|-------|--------|
| i001 | flat | 12,712 | 707.741 |
| i002 | rich | 51,852 | 705.539 |
| i003 | alpha | 107,016 | 672.079 |
| i004 | grey | 111,699 | 659.559 |
| i005 | flat | 16,663 | 738.287 |
| i006 | rich | 178,823 | 689.951 |
| i007 | alpha | 60,890 | 701.871 |
| i008 | grey | 25,481 | 699.634 |

**Total score 696,833** (all 8 instances exact, checker passed). House
baseline fixed-paeth 1.0.0 scores 420,399 on the same set. Two runs of the
program produce byte-identical outputs. Single run: ~14 s for all 8 images,
well inside the 60-second wall.

## Design notes

- **Why fixed filters win here:** screenshots repeat whole rows and large flat
  areas. A per-row filter pick changes the byte pattern row to row, so the
  deflate window finds fewer cross-row matches; one fixed filter keeps
  repeated rows identical and LZ77 matches them. The program still tries the
  adaptive picks and keeps whichever stream is smallest, so it never loses
  when adaptive is better.
- **Why the colour-type reduction matters:** the house baseline writes every
  image as RGBA with Paeth. A flat screenshot with 23 colours becomes a
  1-byte-per-pixel palette image; a grey one becomes 1 byte per pixel
  instead of 4; an opaque rich one drops the alpha channel entirely.
- **Time budget:** the whole set runs in well under the 60-second wall on one
  CPU — seven filterings plus two zlib passes per image, a fixed amount of
  work per image, no clock reads.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
