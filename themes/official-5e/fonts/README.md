# Fonts for the Official 5e theme

These files are the community **Solbera D&D fonts** (`Bookinsanity`, `Mr Eaves
Small Caps`, `Nodesto Caps Condensed`, `Scaly Sans`, `Scaly Sans Caps`), which
are open-source approximations of the commercial typefaces used in the official
D&D 5e books.

- Source: <https://github.com/jonathonf/solbera-dnd-fonts> (assembled from
  Solbera's CC edition, Ryrok's fixes and Ners' "Remake").
- License: **CC-BY-SA-4.0** (see `LICENSE` in this directory). The font files are
  redistributed unmodified apart from filename normalization: spaces were
  removed from the filenames so `fontspec`'s `Path=` lookup can address them.
- Credits: Solbera, Ryrok, Ners, LUCASTUCIOUS and the other contributors listed
  in the upstream README.

The theme uses the fonts through `fontspec` with `Path=fonts/`, so the files must
be staged next to `dnd-module.sty` when compiling. The desktop build embeds them
in the application binary and writes them into the compile work directory.

Users who own the commercial originals (Bookmania, Mrs Eaves, Modesto, FF Scala
Sans) can install them locally: the theme prefers an installed original over the
bundled clone, then falls back to TeX Live/Windows Bookman.

When redistributing this repository or a built installer, keep this directory,
`LICENSE`, and this attribution notice, and preserve the CC-BY-SA-4.0 terms.
