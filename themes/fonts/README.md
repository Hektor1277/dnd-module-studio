# Shared CJK fonts

These are the **Noto Serif SC** and **Noto Sans SC** fonts, used as the
last-resort CJK fallback when the host machine has no usable Chinese font. The
variable sources remain available for browser preview; native LaTeX staging and
source archives use the static Regular/Bold instances because older
`xdvipdfmx` builds can reject variable-font indexes.

- Source: <https://github.com/google/fonts/tree/main/ofl/notoserifsc> and
  <https://github.com/google/fonts/tree/main/ofl/notosanssc>
- License: **SIL Open Font License 1.1** (see `OFL-NotoSerifSC.txt` and
  `OFL-NotoSansSC.txt`). The variable sources are redistributed unmodified.
  Static instances were generated from those sources for native XeLaTeX use;
  their SHA-256 values are recorded below.

| File | SHA-256 |
| --- | --- |
| `NotoSansSC-Regular.ttf` | `2BC9C6F939BD526CF83DEC72769C2B6E65E2E3404D884BEB13690C05CBFF38DE` |
| `NotoSansSC-Bold.ttf` | `36DA63C1C73CE2FB3BD45B74225A729E2B7F68E29B3249554FBF74B83C734266` |
| `NotoSerifSC-Regular.ttf` | `C9C902AE0F594D4EE10CA093D80F153B90083D4198323E38294C6683C492877E` |
| `NotoSerifSC-Bold.ttf` | `161DA5AD3E567C693F3883CC3D559F96FE4812C1EF02B4E266493FAED4FB2494` |

The editor prefers fonts installed on the system (SimSun / DengXian / Microsoft
YaHei / Noto CJK) and only falls back to these bundled files. This keeps output
identical on Chinese Windows while making a clean English Windows install able
to compile and preview Chinese content.
