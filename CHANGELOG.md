# Changelog

## Unreleased
- New setting `syntax`: the letters of the command line option `--syntax=` of your build (`"s"`, `"abfs"`, also written as `"--syntax=abfs"`). With the letter `s` macro arguments replace whole words only from the first line of the project, not only after an `OPT --syntax=...s` in the source. Before, a build with `--syntax=s` made the plugin invent labels such as `gb_exit` from `tag_exit` and hide the typos that look like them. As in sjasmplus (checked with 1.24.0 and 2400 random programs): `OPT --syntax=...` adds letters to the command line, `OPT reset` goes back to the defaults, `OPT pop` to the state `OPT push` saved. The letter `s` works with sjasmplus 1.18.3 or later; sjasmplus 1.18.2 ignores it, so the setting has no effect there.
- The names made by macro expansions (`gb_exit` for `decode gb` of the label `tag_exit` in the macro) are offered by completions and by workspace symbols (Ctrl+T), as labels of the program. The list of unreferenced labels and the other lists are as before. Checked against the symbol tables of sjasmplus 1.24.0 on real projects and with about 3000 random macros: the names are those sjasmplus makes.
- An expansion does not make a name in a block of the macro that is not assembled (`IFDEF`/`IFNDEF`/`ELSE` decided by the defines). Before, `call gb_b` was accepted for a label `tag_b` in the `ELSE` branch that sjasmplus skips, and the name was known to go to definition and the reference counts.
- New setting `codeLensKinds`: which symbols get a code lens (the reference count). Any of `labels` (also data labels), `constants` (`EQU`, `DEFL`), `structs` (with their fields), `macros` and `defines`; all of them by default, as before, an empty list shows none. For example, without `defines` the `0 references` over a define that only the build script reads is gone. `enableCodeLenses` still switches all of them off.
- A define written in the file name of `EMPTYTRD`, `EMPTYTAP`, `OUTPUT`, `TAPOUT`, `HEXOUT`, `LABELSLIST` or `CSPECTMAP` (`EMPTYTRD OutputName .. ".trd"`) was not a use of it: the operands of these directives were not read at all. The name had no define color in that line, no hover and no go to definition, the reference count above the `DEFINE` was one short, and Rename left the line with the old name. sjasmplus replaces defines there like in any other line, also in the operands after the file name, and so do the references now. A word that is not a define (`OUTPUT "f.bin", t`) is still not reported.
- Hover: the comments shown above a definition are the lines that hold nothing but a comment, up to the first line with code. Before, a comment behind code was taken for the comment of the definition below it: in a table of `EQU`s with a comment on every line, the hover of each constant showed the comments of all the lines above it. A comment behind code belongs to that line, which the hover shows as code. In a listing file the address and byte columns in front of the source text are skipped. An indented `;` line that continues the comment of the line above is still a comment line of its own.
- Hover: the value of a constant (`EQU`, `DEFL`) at its definition and at every use, `= 22528 (0x5800, %0101100000000000)`, when it is known (the same values as for the conditions of `IF`: not in a loop, a macro or a branch we do not know, not a string), and the forms of a number that is not a symbol. The prefix of hex numbers is `hexCalculator.hexPrefix`. A number in a comment, a string, a block comment, a Lua block, a temporary label (`1B`) and a listing is not shown. Checked against sjasmplus 1.24.0: the symbol tables of real projects (346 constants), about 10000 random constants, and about 3000 definitions in loops, macros and branches (the value is shown only if it is the one sjasmplus has).
- `IF`, `IFN` and `ELSEIF` are evaluated like sjasmplus does when everything they need is known at that line (numbers, strings, `DEFINE`s, defines of the settings, constants defined by `EQU`/`DEFL` before): the blocks that are not assembled are dimmed and their undefined labels are not reported, and an `ELSE`/`ELSEIF` after a branch that was taken is not assembled. Checked against sjasmplus 1.24.0: 350 conditions in `tests/data/conditions.json` and about 30000 generated expressions, and the listings of real projects show no dimmed line that the assembler assembled. What cannot be known (labels, `$`, `__PASS__`, defines made in loops, macros, unknown branches or by Lua, `DEFINE+`, `IFUSED`) leaves the block as assembled, as before. Inside `DUP`/`REPT`/`WHILE` only numbers, strings and `EQU` constants are known (the body runs many times and may change a `DEFL` variable or a define below the condition); after an `INCLUDE` that is not found the values of `DEFL` variables and defines are forgotten.
- The setting `defines` takes values like the command line: `"NAME=TEXT"` gives the text, `"NAME"` the text 1. Before, `"NAME=TEXT"` was a define with that whole string as its name.
- Quick fixes for "Label not found": up to three labels that the name may have meant, as they are written at that place. A label of another module is written with the module (`clear` for `util.clear`), a local label with its label (`.loop` for `start.loop`), a name with another case is corrected, and a name with a typo (a changed, missing, added or swapped letter) is taken for the label that is alike. Inside a module the name of the module is left out, and a global label that a name of the module hides is written with `@`. Checked against sjasmplus 1.24.0: about 600 random programs with modules and local labels and one broken reference each (every suggestion assembles without an error, and the label that was meant is among them when the name has up to three candidates), and about 1500 references spoiled in real projects (every one was reported, and for all but one, a name made by a macro, a suggestion pointed at the same label again).
- "Label not found" in a file that is walked more than once (a program includes it twice, or two programs include it) was lost when the first walk saw the line in a block that is not assembled, e.g. `IFDEF` of a name that is not defined there: only the first walk of each place was kept. With two programs the warning depended on the order the files were read and could be there in one VS Code session and missing in the next. A reference is now reported when one of the walks assembles the line and does not find the label.

## 0.1.11
- Go to Definition (F12 or Ctrl+click) follows the current program and its `INCLUDE` files. A label in `intro.asm` can now have the same name as one in `intro_198.asm` without opening a list of definitions from both versions. From a shared include, F12 shows the distinct targets reachable in the programs that include it.
- Reference counts, Find All References, Find Labels with no Reference and hover use the same assembly context.

## 0.1.10
- Fixing file associations no longer leaves an entry like `"*.{s,-----…}": "asm-z80-sjasmplus"` behind when NASM Code Lens is not installed: what remains of its glob after `asm` and `inc` are taken out is removed too (it would only open `.s` files as plain text). The same if nothing but its filler of dashes remains. With NASM Code Lens installed the rest stays, it is its `.s` files. An entry that an earlier version left stays: remove it by hand if you don't use NASM Code Lens.

## 0.1.9
- NASM Code Lens (ASM Code Lens 3.x) took the assembler files and the extension did nothing, without a word. On its first start it writes `"*.{asm,inc,s,nasm,yasm,-----…}": "asm-x86-nasm"` to `files.associations`; VS Code takes the longest matching entry, so it wins over `"*.asm": "sjasmplus"`, and after NASM Code Lens is uninstalled the files open as plain text. Globs of several extensions (`*.{asm,inc}`) are now recognized, and which entry wins is decided as in VS Code. The fix takes our file types out of such a glob where it is defined ("Everywhere") or overrides it in the workspace settings ("In this workspace"). The question also comes when a file opens in another language because of the settings, e.g. after another extension changed them.
- Folding: an `IF` block (or any other block) with a label right below its first line folds again. The region of the label above ended on the `IF` line and the region of the label in the block went past `ENDIF`; VS Code drops a range that overlaps another without nesting, here the block. A label now folds up to the next label within the block it is in, and before a block it would not contain completely.
- This extension is the default formatter of sjasmplus files (`"[sjasmplus]": {"editor.defaultFormatter": ...}`): formatting works without choosing a formatter, also when `editor.defaultFormatter` names another extension.
- DeZog: during a debug session the context menu of sjasmplus files and listings has DeZog's items Move Program Counter to Cursor, Disassembly at Cursor and Analyze at Cursor. DeZog shows them only for its own language (`asm-collection`).

## 0.1.8
- Code label or data (semantic colors, outline, completion): the kind of a label follows the first statement after it that assembles something, not only a directive on its own line. A label on its own line above `db`, a label in front of a macro call whose body emits `db`, and labels in front of `INCBIN` are data now. Comments, empty lines, other labels and directives that emit nothing (`IF`, `DUP`, `DISPLAY`, …) are skipped; `ORG`, `ALIGN`, `INCLUDE` and the like end the search. The rule is described in the README.
- Labels made of a macro parameter (`tag_exit` in `MACRO decode tag`, invoked as `decode gb`) are defined for each expansion under the name sjasmplus gives them (`gb_exit`). A use of such a name outside the macro, also before the invocation, is no longer reported as "Label not found". Go to definition leads to the label in the macro and the reference count above it includes the uses of the expanded names. The arguments are bound by position; the parameter replaces the whole name and, unless `OPT --syntax=...s` is in effect (`OPT push`/`pop`/`reset` are followed), sub-words delimited by underscores, as in sjasmplus (`my_arg_x` with the parameter `my_arg`). An argument in angle brackets (`<gb>`) is the text inside. Arguments that cannot be part of a name are ignored. Such names are not renamable (rename would change the uses but not what the macro makes), hover says "Made by a macro expansion".
- `IF EXIST label`, `IFN EXIST label` and `ELSEIF`: the tested label may be absent, so it is not reported, and neither are its uses in the blocks of the condition (including `ELSE`), until `ENDIF`. Other undefined labels in those blocks are still reported.

## 0.1.7
- `INCLUDE` with a define instead of the file name (`DEFINE MAIN_FILE "main.asm"` … `INCLUDE MAIN_FILE`) is followed like sjasmplus does. Before, the file was not found: its defines and macros were missing there, so `IFDEF` blocks were dimmed and macro calls reported as "Label not found". The same for `INCBIN` and other file directives (the define counts as referenced).

## 0.1.6
- `DEFINE+` and `DEFARRAY+` were not recognized as defines, so `IFDEF` of such a name was dimmed.
- After an `INCLUDE` that is not found (e.g. the include path is missing in `includePaths`), `IFDEF` of a name that the project defines somewhere is no longer dimmed: the missing file may define it.

## 0.1.5
- Hex numbers like `#4000` or `#FF0000` are no longer shown as colors with a color picker in sjasmplus files and listings (`editor.colorDecorators` is off for these languages by default).

## 0.1.4
- IFDEF blocks were dimmed when the define was in another file, in two cases: the file is included by several programs and only one of them defines the name (now a line is dimmed only if no program assembles it), or the INCLUDE was not found (e.g. a missing include path), so the file was analyzed on its own (now IFDEF of a name that the project defines somewhere is not dimmed there).

## 0.1.3
- Other extensions for `.asm` (DeZog, Z80 Macro-Assembler, Z80 Assembly) could take the assembler files, and the extension did nothing. Now it notices such a file and offers to associate the files with sjasmplus; "Check file associations" also reports these extensions.
- The extension also activates when an assembler file opens in one of these languages (e.g. a single file without a folder).
- Breakpoints can be set in sjasmplus files and listings (DeZog only enables them for its own list of languages).

## 0.1.2
- Telegram chat for questions and discussion: https://t.me/sjasmpluscodelens (README, Q & A link on the Marketplace).

## 0.1.1
- README: getting started, how to use each feature, all settings and commands, limitations.

## 0.1.0
- Forked from [ASM Code Lens](https://marketplace.visualstudio.com/items?itemName=maziac.asm-code-lens) 2.6.3 by maziac.
- Language ids are now `sjasmplus` and `sjasmplus-list`, settings and commands use the `sjasmplus-code-lens.` prefix.
- Listing files: `.lst` added. Sources: `.s` is no longer associated.
- Markdown code blocks: ```` ```sjasmplus ```` and ```` ```z80 ```` are recognized besides ```` ```asm ````, and ```` ```sjasmplus-list ```` besides ```` ```list ````.
- Removed the donation prompts and the "What's New" page.
- Syntax highlighting rewritten for sjasmplus 1.24: all directives (also with a leading dot) and their argument keywords, documented and undocumented Z80, Z80N and CSpect instructions, all number formats, labels by kind (local, `@`, `!`, temporary, SMC offsets), macros and struct instances, nested block comments, Lua blocks. Keywords of other assemblers (x86, RASM, Game Boy, ...) are gone. The listing grammar follows the real sjasmplus listing columns.
- Typing `af'` no longer inserts a second apostrophe.
- New symbol index instead of the regex search: sources are parsed and walked from the main files through `INCLUDE`s with the sjasmplus rules for modules, local, `@` and `!` labels, structs and struct instances, macro expansion, temporary labels and defines. All features (code lens, definition, references, rename, hover, completion, outline, workspace symbols, unreferenced labels) use it.
- Rename changes only the part of qualified names that belongs to the renamed symbol; modules can be renamed too.
- Folding for `DUP`/`REPT`, `WHILE`, `IF` and `LUA` blocks.
- New settings `includePaths` and `dirbol`; `labels.colon` and `labels.excludes` are removed (no longer needed).
- Features also work for files outside of a workspace folder.
- Formatting ("Format Document", "Format Selection") that adapts to the style of each file: instruction and directive columns, nested code, trailing comments per group of lines; options for keyword case, commas and operand spacing.
- Completions open when typing '.' (local labels, module members).
- Problems for labels that are not defined; IFDEF/IFNDEF blocks that are not assembled are evaluated and dimmed; new setting `defines` for command line defines.
- Semantic highlighting from the symbol index.
- Defines and labels created by Lua (`sj.insert_define`, `sj.insert_label`) are known.
- Offers to fix "files.associations" that send assembler files to another language (e.g. ASM Code Lens 2); commands "Check file associations" and "Associate assembler files with sjasmplus in this workspace".
- Faster re-indexing.
- Fixed: every settings change re-registered all providers, which could drop requests that were in flight.
