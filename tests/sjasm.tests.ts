import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {readCommentsForLine, setCustomCommentPrefix} from '../src/comments';
import {scanLine, TokenKind} from '../src/sjasm/lexer';
import {parseLine, parseText} from '../src/sjasm/parser';
import {Project, ProjectOptions, splitMacroArguments, substituteMacroArguments} from '../src/sjasm/project';


/** Creates a project from in-memory files. The first file is 'main.asm'. */
function makeProject(files: {[name: string]: string}, includePaths: string[] = [], options: ProjectOptions = {}): Project {
	const root = path.resolve('/prj');
	const project = new Project({...options, includePaths: includePaths.map(p => path.join(root, p))});
	for (const [name, text] of Object.entries(files))
		project.setFile(path.join(root, name), text);
	return project;
}

function filePath(name: string): string {
	return path.join(path.resolve('/prj'), name);
}

/** Full names of all label definitions. */
function labelNames(project: Project): string[] {
	return project.getAllDefinitions().filter(d => d.key.startsWith('L:')).map(d => d.name).sort();
}

/** The key a reference at 'line'/'text' resolves to (the n-th occurrence of text on the line). */
function refKey(project: Project, file: string, line: number, text: string, nth = 0): string | undefined {
	const lines = project.getLines(filePath(file))!;
	let col = -1;
	for (let i = 0; i <= nth; i++)
		col = lines[line].indexOf(text, col + 1);
	assert.ok(col >= 0, `'${text}' not found on line ${line}`);
	const occ = project.occurrencesAt(filePath(file), line, col).filter(o => !o.isDef && o.written === text);
	assert.ok(occ.length > 0, `no reference '${text}' at line ${line}`);
	return occ[0].key;
}


suite('sjasm lexer', () => {

	function kinds(line: string) {
		return scanLine(line).tokens.map(t => [t.kind, t.text]);
	}

	test('numbers', () => {
		for (const n of ['12', '12d', '0xc', '$c', '#c', '0ch', '0b1100', '%1100', '1100b', '0q14', '14q', '14o', "12'345", '1_3_7q', '$', '$$'])
			assert.deepEqual(kinds(' ld a,' + n), [[TokenKind.Ident, 'ld'], [TokenKind.Ident, 'a'], [TokenKind.Punct, ','], [TokenKind.Number, n]], n);
	});

	test('modulo vs binary', () => {
		assert.deepEqual(kinds(' db 7%10').map(k => k[1]), ['db', '7', '%', '10']);
		assert.deepEqual(kinds(' db %10').map(k => k[1]), ['db', '%10']);
	});

	test('af\' and strings', () => {
		assert.deepEqual(kinds(" ex af,af'"), [[TokenKind.Ident, 'ex'], [TokenKind.Ident, 'af'], [TokenKind.Punct, ','], [TokenKind.Ident, "af'"]]);
		assert.deepEqual(kinds(' db "a\\"b;c", \'\'\'\', "x"Z').map(k => k[1]), ['db', '"a\\"b;c"', ',', "''''", ',', '"x"Z']);
	});

	test('comments', () => {
		const r = scanLine(' ld a,1 ; comment');
		assert.equal(r.lineCommentStart, 8);
		assert.deepEqual(scanLine(' ld /* c */ a,80').tokens.map(t => t.text), ['ld', 'a', ',', '80']);
		assert.deepEqual(scanLine(' nop // c').tokens.map(t => t.text), ['nop']);
		// Nested block comment spanning lines
		const r1 = scanLine(' nop /* a /* b */');
		assert.equal(r1.blockDepth, 1);
		const r2 = scanLine(' still */ inc a', r1.blockDepth);
		assert.equal(r2.blockDepth, 0);
		assert.deepEqual(r2.tokens.map(t => t.text), ['inc', 'a']);
	});

	test('separators, labels and prefixes', () => {
		assert.deepEqual(kinds(' ld a,b:inc hl :: rld :.: nop').filter(k => k[0] === TokenKind.Separator).map(k => k[1]), [':', '::', ':.:']);
		assert.deepEqual(kinds(' ld hl,$$label + @glob + .loc + $$$other').filter(k => k[0] === TokenKind.Ident).map(k => k[1]), ['ld', 'hl', 'label', '@glob', '.loc', 'other']);
		assert.deepEqual(kinds(' .4 nop')[0], [TokenKind.Number, '.4']);
		assert.deepEqual(kinds(' db "a".."b"').map(k => k[1]), ['db', '"a"', '..', '"b"']);
	});
});


suite('sjasm parser', () => {

	function label(line: string) {
		return parseLine(line).parsed.label?.text;
	}

	test('label field', () => {
		assert.equal(label('label: nop'), 'label');
		assert.equal(label('label nop'), 'label');
		assert.equal(label('.loop djnz .loop'), '.loop');
		assert.equal(label('@Glob:'), '@Glob');
		assert.equal(label('!Keep:'), '!Keep');
		assert.equal(label('@.kip1'), '@.kip1');
		assert.equal(label('1       LD E,A'), '1');
		assert.equal(label('1:      djnz 1B'), '1');
		assert.equal(label('   >Indented: ld b,1'), 'Indented');
		assert.equal(label('answer+1:   ld a,13'), 'answer');
		assert.equal(label('answer+*:   ld a,13'), 'answer');
		assert.equal(label('CNT=0'), 'CNT');
		assert.equal(label('Kip@@ nop'), 'Kip@@');
		assert.equal(label('MAIN.loop? nop'), 'MAIN.loop?');
		assert.equal(label(' nop'), undefined);
		assert.equal(label('; comment'), undefined);
		assert.equal(label('/* c */ nop'), undefined);
	});

	test('statements', () => {
		const p = parseLine('label: ld e,c,d,b:inc hl,de ; c').parsed;
		assert.deepEqual(p.statements.map(s => s.opLower), ['ld', 'inc']);
		assert.deepEqual(p.statements[0].operands.map(t => t.text), ['e', ',', 'c', ',', 'd', ',', 'b']);
		const q = parseLine(' @djnz 1B').parsed.statements[0];
		assert.equal(q.inhibit, true);
		assert.equal(q.opLower, 'djnz');
		assert.equal(parseLine(' .db 1').parsed.statements[0].opLower, 'db');
		assert.equal(parseLine(' .4 nop').parsed.statements[0].opLower, 'nop');
		assert.equal(parseLine('CNT=CNT+1').parsed.statements[0].opLower, '=');
		// The '+' of DEFINE+ and DEFARRAY+ belongs to the directive
		const r = parseLine(' DEFINE+ LEVEL 2').parsed.statements[0];
		assert.equal(r.opLower, 'define+');
		assert.deepEqual(r.operands.map(t => t.text), ['LEVEL', '2']);
		assert.equal(parseLine(' .defarray+ arr 1').parsed.statements[0].opLower, 'defarray+');
		assert.deepEqual(parseLine(' define +1').parsed.statements[0].operands.map(t => t.text), ['+', '1']);
	});

	test('dirbol', () => {
		assert.equal(parseLine('org #8000', 0, 0, false).parsed.label?.text, 'org');
		const p = parseLine('org #8000', 0, 0, true).parsed;
		assert.equal(p.label, undefined);
		assert.equal(p.statements[0].opLower, 'org');
		assert.equal(parseLine('start nop', 0, 0, true).parsed.label?.text, 'start');
	});

	test('lua block and listing', () => {
		const t = parseText(' lua\n x = 5 ; not asm\n endlua\n nop');
		assert.equal(t.parsed[1].lua, true);
		assert.equal(t.parsed[2].statements[0].opLower, 'endlua');
		assert.equal(t.parsed[3].statements[0].opLower, 'nop');

		const lst = parseText([
			'# file opened: src/main.asm',
			'   1  0000              main:  ld a,5',
			'   2+ 8000 3E 05        \t\tret'
		].join('\n'), {listing: true});
		assert.equal(lst.parsed[0].statements.length, 0);
		assert.equal(lst.parsed[1].label?.text, 'main');
		assert.equal(lst.parsed[1].label?.start, 24);
		assert.equal(lst.parsed[2].statements[0].opLower, 'ret');
	});
});


suite('sjasm project', () => {

	test('local labels and modules (docs example 4.1)', () => {
		const p = makeProject({
			'main.asm': [
				'    MODULE main',				// 0
				'Main:',						// 1
				'        CALL SetScreen',		// 2
				'        CALL vdp.Cls',			// 3
				'.loop:',						// 4
				'        LD A,(.event)',		// 5
				'        CALL ProcessEvent',	// 6
				'        DJNZ .loop',			// 7
				'        MODULE vdp',			// 8
				'@SetScreen:',					// 9
				'.loop:',						// 10
				'            RET',				// 11
				'Cls:',							// 12
				'!KeepClsForLocal:',			// 13
				'.loop:      DJNZ .loop',		// 14
				'            RET',				// 15
				'        ENDMODULE',			// 16
				'Main.event DB 0',				// 17
				'    ENDMODULE'					// 18
			].join('\n')
		});
		assert.deepEqual(labelNames(p), ['SetScreen', 'SetScreen.loop', 'main.Main', 'main.Main.event', 'main.Main.loop', 'main.vdp.Cls', 'main.vdp.Cls.loop', 'main.vdp.KeepClsForLocal'].sort());
		assert.equal(refKey(p, 'main.asm', 2, 'SetScreen'), 'L:SetScreen');
		assert.equal(refKey(p, 'main.asm', 3, 'vdp.Cls'), 'L:main.vdp.Cls');
		assert.equal(refKey(p, 'main.asm', 5, '.event'), 'L:main.Main.event');
		assert.equal(refKey(p, 'main.asm', 6, 'ProcessEvent'), undefined);
		assert.equal(refKey(p, 'main.asm', 7, '.loop'), 'L:main.Main.loop');
		assert.equal(refKey(p, 'main.asm', 14, '.loop', 1), 'L:main.vdp.Cls.loop');
		assert.deepEqual(p.getDefinitions('M:main.vdp').map(d => d.line), [8]);
	});

	test('module lookup (docs example 6.37)', () => {
		const p = makeProject({
			'main.asm': [
				'    MODULE xxx',				// 0
				'Kip:',							// 1
				'    ld  hl,@Kip',				// 2
				'    ld  hl,@Kop',				// 3
				'    ld  hl,Kop',				// 4
				'Kop:',							// 5
				'    ld  hl,Kip',				// 6
				'    ld  hl,yyy.Kip',			// 7
				'    ld  hl,nested.Kip',		// 8
				'        MODULE nested',		// 9
				'Kip:        ret',				// 10
				'        ENDMODULE',			// 11
				'    ENDMODULE',				// 12
				'    MODULE yyy',				// 13
				'Kip:    ret',					// 14
				'@Kop:   ret',					// 15
				'    ENDMODULE',				// 16
				'Kip     ret'					// 17
			].join('\n')
		});
		assert.equal(refKey(p, 'main.asm', 2, '@Kip'), 'L:Kip');
		assert.equal(refKey(p, 'main.asm', 3, '@Kop'), 'L:Kop');
		assert.equal(refKey(p, 'main.asm', 4, 'Kop'), 'L:xxx.Kop');
		assert.equal(refKey(p, 'main.asm', 6, 'Kip'), 'L:xxx.Kip');
		assert.equal(refKey(p, 'main.asm', 7, 'yyy.Kip'), 'L:yyy.Kip');
		assert.equal(refKey(p, 'main.asm', 8, 'nested.Kip'), 'L:xxx.nested.Kip');
		assert.deepEqual(p.getReferences('L:xxx.Kip').map(r => r.line), [6]);
	});

	test('no lookup in parent modules', () => {
		const p = makeProject({
			'main.asm': [
				'    module outer',
				'Parent: nop',
				'    module inner',
				'Child: call Parent',
				'    endmodule',
				'    endmodule'
			].join('\n')
		});
		assert.equal(refKey(p, 'main.asm', 3, 'Parent'), undefined);
	});

	test('@ labels and last label resets (docs 4.3, 6.37)', () => {
		const p = makeProject({
			'main.asm': [
				'    MODULE xxx',
				'Label',
				'.Local',
				'@Label',
				'.Local',
				'@yyy.Local',
				'yyy.Local',
				'    ENDMODULE',
				'Kep:',
				'    MODULE zzz',
				'.local:',
				'Kup:',
				'.local',
				'    ENDMODULE',
				'.local:'
			].join('\n')
		});
		assert.deepEqual(labelNames(p), ['Kep', 'Label', 'Label.Local', '_.local', 'xxx.Label', 'xxx.Label.Local', 'xxx.yyy.Local', 'yyy.Local', 'zzz.Kup', 'zzz.Kup.local', 'zzz._.local'].sort());
	});

	test('equ, defl, struct and instances', () => {
		const p = makeProject({
			'main.asm': [
				'Start:  nop',					// 0
				'X EQU 5',						// 1
				'.a:     nop',					// 2
				'Y = 3',						// 3
				'.b:     nop',					// 4
				'    STRUCT SCOLOR',			// 5
				'RED     BYTE 4',				// 6
				'GREEN   BYTE 5',				// 7
				'    ENDS',						// 8
				'.c:     nop',					// 9
				'    STRUCT SDOT',				// 10
				'X       BYTE',					// 11
				'C       SCOLOR 0,0,0',			// 12
				'    ENDS',						// 13
				'COLOR   SCOLOR',				// 14
				'.d:     nop',					// 15
				'DOT1    SDOT',					// 16
				'    ld a,(COLOR.GREEN)',		// 17
				'    ld b,(ix+SCOLOR.GREEN)',	// 18
				'    ld c,(DOT1.C.GREEN)',		// 19
				'    module q',					// 20
				'    STRUCT T',					// 21
				'g       BYTE 0',				// 22
				'    ENDS',						// 23
				'qi      T',					// 24
				'    endmodule',				// 25
				'gi      q.T'					// 26
			].join('\n')
		});
		const names = labelNames(p);
		for (const n of ['X', 'X.a', 'Y', 'Y.b', 'SCOLOR', 'SCOLOR.RED', 'SCOLOR.GREEN', 'SCOLOR.c', 'SDOT', 'SDOT.X', 'SDOT.C', 'COLOR', 'COLOR.d', 'DOT1', 'q.T', 'q.T.g', 'q.qi', 'gi'])
			assert.ok(names.includes(n), n + ' missing in ' + names.join(','));
		// Synthetic instance fields
		assert.equal(p.getDefinitions('L:COLOR.GREEN')[0].derivedFrom, 'L:SCOLOR.GREEN');
		assert.equal(p.getDefinitions('L:DOT1.C.GREEN')[0].derivedFrom, 'L:SCOLOR.GREEN');
		assert.equal(p.getDefinitions('L:gi.g')[0].derivedFrom, 'L:q.T.g');
		assert.equal(p.getDefinitions('L:q.qi.g').length, 1);
		// References of the struct field include the instance fields
		assert.deepEqual(p.getReferences('L:SCOLOR.GREEN').map(r => r.line).sort(), [17, 18, 19]);
		assert.equal(p.getDefinitions('L:X')[0].kind, 'equ');
		assert.equal(p.getDefinitions('L:Y')[0].kind, 'defl');
		assert.equal(p.getDefinitions('L:SCOLOR')[0].kind, 'struct');
		assert.equal(refKey(p, 'main.asm', 14, 'SCOLOR'), 'L:SCOLOR');
	});

	test('macros', () => {
		const p = makeProject({
			'main.asm': [
				'    MACRO mm arg',				// 0
				'.ml     nop',					// 1
				'@.al    nop',					// 2
				'Inm     ld a,arg',				// 3
				'        djnz .ml',				// 4
				'    ENDM',						// 5
				'M2:     mm 5',					// 6
				'.e      nop',					// 7
				'Other   MACRO',				// 8
				'        call M2',				// 9
				'        ENDM',					// 10
				'    module m',					// 11
				'        Other',				// 12
				'    endmodule'					// 13
			].join('\n')
		});
		const names = labelNames(p);
		for (const n of ['M2', 'M2.al', 'Inm', 'Inm.e'])
			assert.ok(names.includes(n), n + ' missing in ' + names.join(','));
		assert.equal(refKey(p, 'main.asm', 4, '.ml'), 'ML:mm>.ml');
		assert.equal(refKey(p, 'main.asm', 6, 'mm'), 'X:mm');
		assert.equal(refKey(p, 'main.asm', 12, 'Other'), 'X:Other');
		// 'arg' is a macro parameter, not a reference
		const lines = p.getLines(filePath('main.asm'))!;
		assert.equal(p.occurrencesAt(filePath('main.asm'), 3, lines[3].indexOf('arg')).length, 0);
		// Body reference resolved in the context of the invocation (module m): M2 is global
		assert.equal(refKey(p, 'main.asm', 9, 'M2'), 'L:M2');
		assert.deepEqual(p.getDefinitions('X:Other').map(d => d.line), [8]);
	});

	test('temporary labels', () => {
		const p = makeProject({
			'main.asm': [
				'        JR NC,1_F',			// 0
				'        INC D',				// 1
				'1       LD E,A',				// 2
				'2       LD B,4',				// 3
				'        DJNZ 2_B',				// 4
				'        jr 1B',				// 5
				'        ld hl,1B',				// 6
				'1:      djnz 1B'				// 7
			].join('\n')
		});
		const def1 = p.occurrencesAt(filePath('main.asm'), 2, 0)[0].key;
		const def2 = p.occurrencesAt(filePath('main.asm'), 3, 0)[0].key;
		const def3 = p.occurrencesAt(filePath('main.asm'), 7, 0)[0].key;
		assert.equal(refKey(p, 'main.asm', 0, '1_F'), def1);
		assert.equal(refKey(p, 'main.asm', 4, '2_B'), def2);
		assert.equal(refKey(p, 'main.asm', 5, '1B'), def1);
		assert.equal(p.occurrencesAt(filePath('main.asm'), 6, 12).length, 0);	// binary 1, not a label
		assert.equal(refKey(p, 'main.asm', 7, '1B'), def3);
	});

	test('includes carry the module and the last label', () => {
		const p = makeProject({
			'main.asm': [
				'    module game',
				'    include "lib/util.asm"',
				'    include <inc.asm>',
				'    endmodule',
				'    call game.util_fn'
			].join('\n'),
			'lib/util.asm': [
				'util_fn: ret',
				'.loc: jr .loc'
			].join('\n'),
			'include/inc.asm': 'from_inc: nop'
		}, ['include']);
		assert.deepEqual(labelNames(p), ['game.from_inc', 'game.util_fn', 'game.util_fn.loc']);
		assert.equal(refKey(p, 'main.asm', 4, 'game.util_fn'), 'L:game.util_fn');
		const lines = p.getLines(filePath('main.asm'))!;
		assert.equal(p.includeAt(filePath('main.asm'), 1, lines[1].indexOf('lib'))?.target, filePath('lib/util.asm'));
		assert.equal(p.includeAt(filePath('main.asm'), 2, lines[2].indexOf('inc.asm'))?.target, filePath('include/inc.asm'));
	});

	test('defines, conditions and registers', () => {
		const p = makeProject({
			'main.asm': [
				'    DEFINE DEBUG 1',			// 0
				'    IFDEF DEBUG',				// 1
				'    ld a,DEBUG',				// 2
				'    ENDIF',					// 3
				'z_lbl: jp z,z_lbl',			// 4
				'    call z_lbl, z,z_lbl',		// 5
				'    ld a,(ix+5)',				// 6
				'    UNDEFINE DEBUG',			// 7
				'    ld a,DEBUG'				// 8
			].join('\n')
		});
		assert.equal(refKey(p, 'main.asm', 1, 'DEBUG'), 'D:DEBUG');
		assert.equal(refKey(p, 'main.asm', 2, 'DEBUG'), 'D:DEBUG');
		assert.equal(refKey(p, 'main.asm', 7, 'DEBUG'), 'D:DEBUG');
		// After UNDEFINE it is a label reference (unresolved)
		assert.equal(refKey(p, 'main.asm', 8, 'DEBUG'), undefined);
		assert.deepEqual(p.getReferences('L:z_lbl').map(r => r.line), [4, 5, 5]);
		assert.equal(p.getUnresolved().length, 1);
	});

	test('listing file (tests/data/sample.list)', () => {
		const file = path.join(__dirname, '../../tests/data/sample.list');
		const p = new Project();
		p.setFile(file, fs.readFileSync(file, 'utf8'), true);
		const clear = p.getDefinitions('L:clear_screen');
		assert.equal(clear.length, 1);
		assert.equal(clear[0].start, 24);
		assert.deepEqual(p.getReferences('L:clear_screen').map(r => r.line + 1), [592, 972]);
		assert.deepEqual(p.getReferences('L:fill_backg').map(r => r.line + 1), [213, 640]);
		// The file is known as a listing; the comments above a label skip the address columns
		assert.equal(p.isListing(file), true);
		assert.equal(p.isListing(file + '.other'), false);
		setCustomCommentPrefix();
		const lines = p.getLines(file)!;
		const above = (label: string) => readCommentsForLine(lines, p.getDefinitions('L:' + label)[0].line, true).map(c => c.trim());
		assert.deepEqual(above('clear_screen'), ['Clears the screen']);
		assert.deepEqual(above('pause'), ['Pauses for a while.', 'de: wait time, ca. de*0.1ms']);
		// ... and are not found when the file is taken for source text
		assert.deepEqual(readCommentsForLine(lines, p.getDefinitions('L:pause')[0].line), []);
	});

	test('a source file is not a listing', () => {
		const p = makeProject({'main.asm': 'start: nop'});
		assert.equal(p.isListing(path.resolve('/prj/main.asm')), false);
	});

	test('modules and structs (tests/data/modulesstruct.asm)', () => {
		const file = path.join(__dirname, '../../tests/data/modulesstruct.asm');
		const p = new Project();
		p.setFile(file, fs.readFileSync(file, 'utf8'));
		const names = labelNames(p);
		for (const n of ['TestSuite_ClearScreen.UT_clear_screen', 'TestSuite_Fill.FILL_MEMORY_SIZE', 'mlbl4.local'])
			assert.ok(names.includes(n), n);
	});

	test('data directives and CSpect instructions are not references', () => {
		const p = makeProject({
			'main.asm': [
				'val     WORD 5',
				'        break',
				'        exd',
				'        ld hl,val'
			].join('\n')
		});
		assert.equal(p.getDefinitions('L:val')[0].kind, 'data');
		assert.equal(p.getUnresolved().length, 0);
		assert.equal(p.getReferences('L:val').length, 1);
	});

	test('data or code: the first statement after the label that emits something', () => {
		const p = makeProject({
			'main.asm': [
				'    MACRO emit_data',
				'    db 1,2,3',
				'    ENDM',
				'    MACRO emit_code',
				'    ld a,b',
				'    db 0',
				'    ENDM',
				'    MACRO show',
				'    DISPLAY "x"',
				'    ENDM',
				'    MACRO inner',
				'in_body',
				'    dw 0',
				'    ENDM',
				'    MACRO outer',
				'    inner',
				'    ENDM',
				'    MACRO self',
				'    self',
				'    ENDM',
				'    STRUCT pt',
				'x   byte 0',
				'    ENDS',
				'on_same_line  db 1',
				'own_line      ; comment',
				'',
				'other_label',
				'    db 2',
				'macro_data  emit_data',
				'macro_code  emit_code',
				'nested      outer',
				'silent      show',
				'    dz "a"',
				'table',
				'    DUP 4',
				'    db 0',
				'    EDUP',
				'guarded',
				'    IFDEF X',
				'    ld a,1',
				'    ENDIF',
				'gfx',
				'    INCBIN "gfx.bin"',
				'point       pt',
				'moved',
				'    ORG #8000',
				'    db 0',
				'recursive   self',
				'code1',
				'    nop',
				'last'
			].join('\n')
		});
		const kind = (name: string) => p.getDefinitions('L:' + name)[0]?.kind;
		for (const n of ['on_same_line', 'own_line', 'other_label', 'macro_data', 'nested', 'silent', 'table', 'gfx', 'point', 'in_body'])
			assert.equal(kind(n), 'data', n);
		for (const n of ['macro_code', 'guarded', 'moved', 'recursive', 'code1', 'last'])
			assert.equal(kind(n), 'label', n);
	});

	test('suggestions for an unknown label: another module, another case, a typo, a local label of another label', () => {
		const p = makeProject({
			'main.asm': [
				'    DEVICE ZXSPECTRUM48',		// 0
				'    MODULE util',				// 1
				'clear   nop',					// 2
				'.fast   nop',					// 3
				'    ENDMODULE',				// 4
				'    MODULE screen',			// 5
				'base    equ #4000',			// 6
				'    ENDMODULE',				// 7
				'start   nop',					// 8
				'.loop   nop',					// 9
				'other   nop',					// 10: the local labels below belong to "other"
				'.loopx  nop',					// 11
				'    call clear',				// 12
				'    call Clear',				// 13
				'    call Start',				// 14
				'    call strat',				// 15
				'    call baze',				// 16
				'    jr .loopz',				// 17
				'    jr .loop',					// 18
				'    call zzz',					// 19
				'    call ab',					// 20
				'    call utl.clear'			// 21
			].join('\n')
		});
		const at = (line: number, written: string) => p.suggestLabels(filePath('main.asm'), line, written);
		assert.deepEqual(at(12, 'clear'), ['util.clear'], 'a label of another module, written without it');
		assert.deepEqual(at(13, 'Clear'), ['util.clear'], 'another case, and another module');
		assert.deepEqual(at(14, 'Start'), ['start'], 'another case');
		assert.deepEqual(at(15, 'strat'), ['start'], 'two letters swapped');
		assert.deepEqual(at(16, 'baze'), ['screen.base'], 'a typo in the label of a module');
		assert.deepEqual(at(17, '.loopz'), ['.loopx', 'start.loop'], 'a typo: the local labels of this label first, then the ones of another');
		assert.deepEqual(at(18, '.loop'), ['start.loop'], 'a local label of another label: written with it');
		assert.deepEqual(at(19, 'zzz'), [], 'nothing alike');
		assert.deepEqual(at(20, 'ab'), [], 'a short name has no typos');
		assert.deepEqual(at(21, 'utl.clear'), ['util.clear'], 'a typo in the module');
	});

	test('suggestions: a name of up to three characters has no typos, a longer one has', () => {
		const p = makeProject({
			'main.asm': [
				'    DEVICE ZXSPECTRUM48',		// 0
				'abc     nop',					// 1
				'xyzw    nop',					// 2
				'    call abd',					// 3: alike "abc", but short
				'    call xyzq'					// 4: alike "xyzw"
			].join('\n')
		});
		assert.deepEqual(p.suggestLabels(filePath('main.asm'), 3, 'abd'), [], 'three characters');
		assert.deepEqual(p.suggestLabels(filePath('main.asm'), 4, 'xyzq'), ['xyzw'], 'four characters');
	});

	test('suggestions: inside a module the name of the module is left out, a global label that a name of the module hides is written with @', () => {
		const p = makeProject({
			'main.asm': [
				'    DEVICE ZXSPECTRUM48',		// 0
				'    MODULE m',					// 1
				'x       nop',					// 2
				'    call X',					// 3: in module m
				'    ENDMODULE',				// 4
				'x       nop',					// 5: the global x
				'    MODULE m',					// 6
				'    call X',					// 7
				'    ENDMODULE',				// 8
				'    call X'					// 9: not in a module
			].join('\n')
		});
		const at = (line: number) => p.suggestLabels(filePath('main.asm'), line, 'X');
		assert.deepEqual(at(3), ['x', '@x'], 'x is m.x here, the global x needs @');
		assert.deepEqual(at(7), ['x', '@x']);
		assert.deepEqual(at(9), ['x', 'm.x'], 'the global x first');
	});

	test('conditional assembly: inactive blocks', () => {
		const p = makeProject({
			'main.asm': [
				'    DEVICE ZXSPECTRUM48',	// 0
				'    IFDEF DEBUG',			// 1
				'    call missing1',		// 2: inactive
				'    DEFINE INNER',			// 3: inactive, does not define
				'    ELSE',					// 4
				'    call missing2',		// 5: active
				'    ENDIF',				// 6
				'    IFDEF INNER',			// 7
				'    call missing3',		// 8: inactive
				'    ELSEIF 1',				// 9: the IFDEF above was not taken, 1 is true
				'    call missing4',		// 10: active
				'    ELSE',					// 11
				'    call missing5',		// 12: inactive (a branch was taken)
				'    ENDIF',				// 13
				'    IFDEF CMDLINE',		// 14
				'    call missing6',		// 15: active, defined on the command line
				'    ENDIF',				// 16
				'    IFNDEF DEBUG',			// 17
				'    nop',					// 18: active
				'    ELSEIF 1',				// 19
				'    call missing7',		// 20: inactive (a branch was taken)
				'    ELSE',					// 21
				'    call missing8',		// 22: inactive
				'    ENDIF'					// 23
			].join('\n')
		});
		p.setOptions({defines: ['CMDLINE']});
		const reported = p.getReportableUnresolved().map(r => r.written).sort();
		assert.deepEqual(reported, ['missing2', 'missing4', 'missing6']);
		assert.deepEqual(p.getInactiveLines(filePath('main.asm')), [2, 3, 8, 12, 20, 22]);
	});

	test('conditional assembly: defines of other files', () => {
		const code = [
			'    IFDEF FOO',		// 0
			'    nop',				// 1
			'    ENDIF',			// 2
			'    IFNDEF FOO',		// 3
			'    nop',				// 4
			'    ENDIF',			// 5
			'    IFDEF NOWHERE',	// 6
			'    nop',				// 7: never defined in the project
			'    ENDIF'
		].join('\n');
		// Included by two programs, FOO defined in one: inactive only if inactive in both
		const two = makeProject({
			'test.asm': '    DEVICE ZXSPECTRUM48\n    include "code.asm"',
			'main.asm': '    DEVICE ZXSPECTRUM48\n    DEFINE FOO\n    include "code.asm"',
			'code.asm': code
		});
		assert.deepEqual(two.getInactiveLines(filePath('code.asm')), [7]);
		// The INCLUDE is not found (no include path): the file is a fragment, FOO is unknown there
		const fragment = makeProject({
			'main.asm': '    DEVICE ZXSPECTRUM48\n    DEFINE FOO\n    include "code.asm"',
			'src/code.asm': code
		});
		assert.deepEqual(fragment.getInactiveLines(filePath('src/code.asm')), [7]);
		// With the include path it is part of the program
		const found = makeProject({
			'main.asm': '    DEVICE ZXSPECTRUM48\n    DEFINE FOO\n    include "code.asm"',
			'src/code.asm': code
		}, ['src']);
		assert.deepEqual(found.getInactiveLines(filePath('src/code.asm')), [4, 7]);
		// The included file that defines FOO is not found: after the INCLUDE, FOO is unknown
		const missing = makeProject({
			'build.asm': '    include "main.asm"\n' + code,
			'src/main.asm': '    DEFINE FOO'
		});
		assert.deepEqual(missing.getInactiveLines(filePath('build.asm')), [8]);
		// DEFINE+ defines too
		const redefine = makeProject({
			'build.asm': '    include "main.asm"\n' + code,
			'main.asm': '    DEFINE+ FOO'
		});
		assert.deepEqual(redefine.getInactiveLines(filePath('build.asm')), [5, 8]);
	});

	test('INCLUDE of a file name given by a define', () => {
		const p = makeProject({
			'defines.asm': '    DEFINE MAIN_FILE "main.asm"\n    DEFINE LIB lib/macros.asm\n    DEFINE INDIRECT MAIN_FILE',
			'build.asm': [
				'    DEVICE ZXSPECTRUM48',	// 0
				'    include "defines.asm"',	// 1
				'    include MAIN_FILE',		// 2
				'    include LIB',			// 3
				'    IFNDEF LEVEL1',		// 4
				'    nop',				// 5: inactive, LEVEL1 is defined in main.asm
				'    ENDIF',				// 6
				'    fill_it 5'			// 7: macro of lib/macros.asm
			].join('\n'),
			'main.asm': '    DEFINE LEVEL1',
			'lib/macros.asm': '    MACRO fill_it n\n    ld a,n\n    ENDM',
			'other.asm': '    DEVICE ZXSPECTRUM48\n    include "defines.asm"\n    include INDIRECT'
		});
		assert.deepEqual(p.getInactiveLines(filePath('build.asm')), [5]);
		assert.deepEqual(p.getReportableUnresolved().map(r => r.written), []);
		assert.equal(p.includeAt(filePath('build.asm'), 2, 14)?.target, filePath('main.asm'));
		assert.equal(p.includeAt(filePath('build.asm'), 3, 14)?.target, filePath('lib/macros.asm'));
		assert.equal(p.includeAt(filePath('other.asm'), 2, 14)?.target, filePath('main.asm'));
		// The define is referenced by the INCLUDE
		assert.equal(refKey(p, 'build.asm', 2, 'MAIN_FILE'), 'D:MAIN_FILE');
	});

	test('a define in the file name of EMPTYTRD, EMPTYTAP, OUTPUT, TAPOUT, HEXOUT, LABELSLIST and CSPECTMAP is a use of it', () => {
		// sjasmplus replaces the define in the whole line, also behind the first operand
		const p = makeProject({
			'main.asm': [
				'    DEVICE ZXSPECTRUM48',				// 0
				'    DEFINE NAME "build/disk"',			// 1
				'    EMPTYTRD NAME .. ".trd"',			// 2
				'    EMPTYTAP "build/" .. NAME .. ".tap"',	// 3
				'    OUTPUT NAME',					// 4
				'    TAPOUT "x.tap", NAME',				// 5
				'    HEXOUT NAME .. ".hex"',			// 6
				'    LABELSLIST NAME .. ".lbl", 1',		// 7
				'    CSPECTMAP NAME',				// 8
				'    EMPTYTRD "NAME.trd"',				// 9: inside a string: not a use
				'    OUTPUT "f.bin", t',				// 10: the mode is not a label
				'    EMPTYTAP other_name'				// 11: not a define
			].join('\n')
		});
		assert.deepEqual(p.getReferences('D:NAME').map(r => r.line).sort((a, b) => a - b), [2, 3, 4, 5, 6, 7, 8]);
		assert.equal(refKey(p, 'main.asm', 2, 'NAME'), 'D:NAME');
		assert.equal(refKey(p, 'main.asm', 3, 'NAME'), 'D:NAME');
		// Words that are no define stay quiet
		assert.deepEqual(p.getReportableUnresolved().map(r => r.written), []);
	});

	test('soft references: macro arguments, define values, IFDEF, ASSERT, SAVETAP, Lua', () => {
		const p = makeProject({
			'main.asm': [
				'    DEVICE ZXSPECTRUM48',
				'    MACRO m arg',
				'    ld a,arg',
				'    ENDM',
				'    m some_text',
				'    DEFINE NAME game.trd',
				'    IFDEF UNKNOWN_DEFINE',
				'    ENDIF',
				'    ASSERT 1, this is a message',
				'    SAVETAP "x.tap", CODE, "name", 0, 1',
				'    LUA',
				'    sj.insert_define("FROM_LUA", 5)',
				'    ENDLUA',
				'    ld a,FROM_LUA'
			].join('\n')
		});
		assert.deepEqual(p.getReportableUnresolved().map(r => r.written), []);
		assert.equal(p.getDefinitions('D:FROM_LUA').length, 1);
		assert.equal(refKey(p, 'main.asm', 13, 'FROM_LUA'), 'D:FROM_LUA');
	});

	test('macro parameter glued into label names (default syntax: parts between underscores)', () => {
		const p = makeProject({
			'main.asm': [
				'    DEVICE ZXSPECTRUM48',		// 0
				'    MACRO decode tag',			// 1
				'tag_exit nop',				// 2
				'    jr tag_exit',			// 3
				'    ENDM',						// 4
				'    call gb_exit',			// 5: before the invocation
				'    decode gb',				// 6
				'    call gb_exit'			// 7
			].join('\n')
		});
		assert.deepEqual(p.getReportableUnresolved().map(r => r.written), []);
		assert.equal(refKey(p, 'main.asm', 5, 'gb_exit'), 'L:gb_exit');
		assert.equal(refKey(p, 'main.asm', 7, 'gb_exit'), 'L:gb_exit');
		const defs = p.getDefinitions('L:gb_exit');
		assert.equal(defs.length, 1);
		assert.equal(defs[0].derivedFrom, 'L:tag_exit');
		assert.equal(defs[0].synthetic, true);
		assert.deepEqual([defs[0].line, defs[0].start], [2, 0], 'located at the label in the macro body');
		// The reference count above the label in the body: the jr in the body and both calls from outside
		assert.equal(p.getReferences('L:tag_exit').length, 3);
	});

	test('macro parameter: whole word, parts, and names that merely contain it', () => {
		const p = makeProject({
			'main.asm': [
				'    DEVICE ZXSPECTRUM48',
				'    MACRO m tag',
				'tag_a   nop',
				'a_tag_b nop',
				'tag     nop',
				'xtag    nop',
				'tag1    nop',
				'    ENDM',
				'    m GB'
			].join('\n')
		});
		for (const n of ['GB_a', 'a_GB_b', 'GB'])
			assert.equal(p.getDefinitions('L:' + n).length, 1, n);
		for (const n of ['xGB', 'GB1'])
			assert.equal(p.getDefinitions('L:' + n).length, 0, n);
	});

	test('macro parameters under opt --syntax=s: whole words only', () => {
		const p = makeProject({
			'main.asm': [
				'    DEVICE ZXSPECTRUM48',		// 0
				'    opt --syntax=s',			// 1
				'    MACRO m tag',				// 2
				'tag_a   nop',					// 3
				'tag     nop',					// 4
				'    ENDM',						// 5
				'    m GB',						// 6
				'    call GB',					// 7
				'    call GB_a'					// 8
			].join('\n')
		});
		assert.equal(p.getDefinitions('L:GB').length, 1);
		assert.equal(p.getDefinitions('L:GB_a').length, 0);
		assert.deepEqual(p.getReportableUnresolved().map(r => r.written), ['GB_a']);
	});

	test('macro parameters: several parameters and several invocations', () => {
		const p = makeProject({
			'main.asm': [
				'    DEVICE ZXSPECTRUM48',
				'    MACRO two a, b',
				'a_b_x   nop',
				'    ENDM',
				'    two p, q',
				'    two r,s',
				'    call p_q_x',
				'    call r_s_x'
			].join('\n')
		});
		assert.deepEqual(p.getReportableUnresolved().map(r => r.written), []);
		assert.deepEqual(p.getDerivedKeys('L:a_b_x').sort(), ['L:p_q_x', 'L:r_s_x']);
	});

	test('splitMacroArguments: commas inside brackets and strings do not split', () => {
		const split = (line: string) => {
			const st = parseLine(line).parsed.statements[0];
			return splitMacroArguments(line, st.operands);
		};
		assert.deepEqual(split(' m a, b'), ['a', 'b']);
		assert.deepEqual(split(' m (1,2), x+y'), ['(1,2)', 'x+y']);
		assert.deepEqual(split(' m "a,b", c'), ['"a,b"', 'c']);
		assert.deepEqual(split(' m a,,c'), ['a', '', 'c']);
		assert.deepEqual(split(' m'), ['']);
	});

	test('substituteMacroArguments', () => {
		const args = new Map([['tag', 'gb'], ['n', '5']]);
		assert.equal(substituteMacroArguments('tag_exit', args, false), 'gb_exit');
		assert.equal(substituteMacroArguments('a_tag_b', args, false), 'a_gb_b');
		assert.equal(substituteMacroArguments('tag', args, false), 'gb');
		assert.equal(substituteMacroArguments('xtag', args, false), undefined);
		assert.equal(substituteMacroArguments('tag_exit', args, true), undefined, '--syntax=s: whole words only');
		assert.equal(substituteMacroArguments('tag', args, true), 'gb');
		assert.equal(substituteMacroArguments('n_x', args, false), undefined, 'a label cannot start with a digit');
		assert.equal(substituteMacroArguments('tag_x', new Map(), false), undefined);
		// Checked with sjasmplus 1.20.3
		const long = new Map([['my_arg', 'foo'], ['b', 'B']]);
		assert.equal(substituteMacroArguments('my_arg', long, false), 'foo', 'a parameter with an underscore');
		assert.equal(substituteMacroArguments('my_arg_x', long, false), 'foo_x');
		assert.equal(substituteMacroArguments('x_my_arg', long, false), 'x_foo');
		assert.equal(substituteMacroArguments('my', long, false), undefined);
		assert.equal(substituteMacroArguments('_b', long, false), '_B');
		assert.equal(substituteMacroArguments('a__b', long, false), 'a__B');
		assert.equal(substituteMacroArguments('b.x', long, false), undefined, 'a dot does not delimit sub-words');
		assert.equal(substituteMacroArguments('_x', new Map([['_x', 'y']]), false), 'y');
		assert.equal(substituteMacroArguments('a_x', new Map([['_x', 'y']]), false), undefined, 'inside a name not starting with an underscore');
	});

	test('opt push/pop/reset and --syntax letters for macro arguments', () => {
		const p = makeProject({
			'main.asm': [
				'    DEVICE ZXSPECTRUM48',		// 0
				'    MACRO w tag',				// 1
				'tag_w   nop',					// 2
				'    ENDM',						// 3
				'    opt push --syntax=s',		// 4
				'    w ww',						// 5
				'    opt --syntax=a',			// 6: letters only switch options on
				'    w xx',						// 7
				'    opt pop',					// 8
				'    w vv',						// 9
				'    opt --syntax=s',			// 10
				'    opt reset',				// 11
				'    w rr',						// 12
				'    call ww_w, xx_w, vv_w, rr_w'
			].join('\n')
		});
		assert.deepEqual(p.getDerivedKeys('L:tag_w').sort(), ['L:rr_w', 'L:vv_w']);
	});

	test('setting syntax: the letters of --syntax= of the command line, "s" means whole words from the start', () => {
		const source = [
			'    DEVICE ZXSPECTRUM48',		// 0
			'    MACRO m tag',				// 1
			'tag_a   nop',					// 2
			'    ENDM',						// 3
			'    m GB',						// 4
			'    call GB_a'					// 5
		].join('\n');
		const unresolved = (syntax?: string) => makeProject({'main.asm': source}, [], {syntax}).getReportableUnresolved().map(r => r.written);
		assert.deepEqual(unresolved(), [], 'not set: sub-words, as sjasmplus without --syntax');
		assert.deepEqual(unresolved(''), [], 'empty');
		assert.deepEqual(unresolved('abfw'), [], 'letters without s');
		assert.deepEqual(unresolved('s'), ['GB_a']);
		assert.deepEqual(unresolved('abfs'), ['GB_a'], 'among other letters');
		assert.deepEqual(unresolved('--syntax=abfs'), ['GB_a'], 'the whole option as written on the command line');
		assert.deepEqual(unresolved('  --syntax=s '), ['GB_a'], 'with white space');
	});

	test('setting syntax and OPT: letters are added, reset goes to the defaults, pop to the state saved by push (sjasmplus 1.24.0 --syntax=abfs)', () => {
		const p = makeProject({
			'main.asm': [
				'    DEVICE ZXSPECTRUM48',		// 0
				'    MACRO w tag',				// 1
				'tag_w   nop',					// 2
				'    ENDM',						// 3
				'    w aa',						// 4: the command line has s: whole words
				'    opt --syntax=a',			// 5: letters are added, s stays
				'    w bb',						// 6
				'    opt push reset',			// 7
				'    w cc',						// 8: reset is the defaults, sub-words
				'    opt pop',					// 9
				'    w dd',						// 10: back to the command line
				'    opt reset',				// 11
				'    w ee'						// 12: sub-words
			].join('\n')
		}, [], {syntax: 'abfs'});
		assert.deepEqual(p.getDerivedKeys('L:tag_w').sort(), ['L:cc_w', 'L:ee_w']);
	});

	test('setting syntax: a change of the options is followed', () => {
		const p = makeProject({
			'main.asm': [
				'    DEVICE ZXSPECTRUM48',
				'    MACRO m tag',
				'tag_a   nop',
				'    ENDM',
				'    m GB'
			].join('\n')
		});
		assert.deepEqual(p.getDerivedKeys('L:tag_a'), ['L:GB_a']);
		p.setOptions({includePaths: [], syntax: 's'});
		assert.deepEqual(p.getDerivedKeys('L:tag_a'), []);
		p.setOptions({includePaths: []});
		assert.deepEqual(p.getDerivedKeys('L:tag_a'), ['L:GB_a']);
	});

	test('names made by macro expansions: a list of their own, not in the list of the definitions of the source', () => {
		const p = makeProject({
			'main.asm': [
				'    DEVICE ZXSPECTRUM48',		// 0
				'    MACRO decode tag',			// 1
				'tag_exit   ret',				// 2
				'    ENDM',						// 3
				'    STRUCT POINT',				// 4
				'x   BYTE',						// 5
				'    ENDS',						// 6
				'    decode gb',				// 7
				'    decode xx',				// 8
				'    decode gb',				// 9: the same name again
				'pos POINT'					// 10: its field pos.x is not made by a macro
			].join('\n')
		});
		const made = p.getMadeDefinitions();
		assert.deepEqual(made.map(d => d.name).sort(), ['gb_exit', 'xx_exit']);
		assert.ok(made.every(d => d.line === 2 && d.derivedFrom === 'L:tag_exit' && d.kind === 'label'), 'defined at the label in the macro');
		assert.ok(!p.getAllDefinitions().some(d => d.name === 'gb_exit'), 'getAllDefinitions: the source only');
		assert.deepEqual(p.getDefinitionsInFile(filePath('main.asm')).filter(d => d.name.endsWith('_exit')).map(d => d.name), ['tag_exit']);
	});

	test('names made by macro expansions: not from a branch that is not assembled (sjasmplus 1.24.0 makes only gb_a here)', () => {
		const source = [
			'    DEVICE ZXSPECTRUM48',		// 0
			'    MACRO m tag',				// 1
			'    IFNDEF small',				// 2
			'tag_a   nop',					// 3
			'    ELSE',						// 4
			'tag_b   nop',					// 5
			'    ENDIF',					// 6
			'    IF unknown_value == 1',	// 7: not known: both branches count
			'tag_c   nop',					// 8
			'    ELSE',						// 9
			'tag_d   nop',					// 10
			'    ENDIF',					// 11
			'    ENDM',						// 12
			'    m gb',						// 13
			'    call gb_a',				// 14
			'    call gb_b'					// 15
		].join('\n');
		const p = makeProject({'main.asm': source});
		assert.deepEqual(p.getMadeDefinitions().map(d => d.name).sort(), ['gb_a', 'gb_c', 'gb_d']);
		assert.deepEqual(p.getReportableUnresolved().map(r => r.written).filter(w => w.startsWith('gb_')), ['gb_b'], 'gb_b does not exist, as in sjasmplus');
		const small = makeProject({'main.asm': source}, [], {defines: ['small']});
		assert.deepEqual(small.getMadeDefinitions().map(d => d.name).sort(), ['gb_b', 'gb_c', 'gb_d']);
	});

	test('macro arguments in angle brackets', () => {
		const split = (line: string) => splitMacroArguments(line, parseLine(line).parsed.statements[0].operands);
		assert.deepEqual(split(' m <x>, y'), ['x', 'y']);
		assert.deepEqual(split(' m <p, q>, r'), ['p, q', 'r']);
		assert.deepEqual(split(' m a<b, c>d'), ['a<b', 'c>d']);
	});

	test('macro arguments that cannot be part of a name are ignored', () => {
		const p = makeProject({
			'main.asm': [
				'    DEVICE ZXSPECTRUM48',
				'    MACRO m tag',
				'tag_a   nop',
				'    ENDM',
				'    m 5',
				'    m 1+2',
				'    m',
				'    m "text"'
			].join('\n')
		});
		assert.deepEqual(p.getDerivedKeys('L:tag_a'), []);
	});

	test('exist: the label may be absent, also in the blocks the condition guards', () => {
		const p = makeProject({
			'main.asm': [
				'    DEVICE ZXSPECTRUM48',		// 0
				'    if exist Optional',		// 1
				'    db Optional',				// 2
				'    endif',					// 3
				'    if !exist Optional',		// 4
				'    nop',						// 5
				'    else',						// 6
				'    db Optional',				// 7
				'    endif',					// 8
				'    ifn exist Optional',		// 9
				'    endif',					// 10
				'    db Optional'				// 11: not guarded
			].join('\n')
		});
		const left = p.getReportableUnresolved();
		assert.deepEqual(left.map(r => [r.written, r.line]), [['Optional', 11]]);
	});

	test('each assembly indexes its own unused macro bodies and expansions', () => {
		const macro = '    macro build\nentry: ret\n    endm';
		const p = makeProject({
			'intro.asm': macro,
			'variant.asm': macro + '\n    build',
			'other.asm': '    build\n    jr entry'
		});
		const defs = p.getDefinitions('L:entry');
		assert.deepEqual(defs.map(d => path.basename(d.file)).sort(), ['intro.asm', 'variant.asm']);
		const use = p.occurrencesAt(filePath('other.asm'), 1, 8)[0];
		assert.deepEqual(p.getDefinitions('L:entry', use.roots), []);
	});

	test('IF with a condition that is known: the blocks are active or inactive', () => {
		const p = makeProject({
			'main.asm': [
				'    DEVICE ZXSPECTRUM48',							// 0
				'    DEFINE Format "trd"',						// 1
				'    IF Format = "trd" || Format = "both"',	// 2
				'    call m_active1',								// 3
				'    ELSE',											// 4
				'    call m_dim1',									// 5: inactive
				'    ENDIF',										// 6
				'    IF Format = "tap"',							// 7
				'    call m_dim2',									// 8: inactive
				'    ELSEIF Format = "trd"',						// 9
				'    call m_active2',								// 10
				'    ELSE',											// 11
				'    call m_dim3',									// 12: inactive (a branch was taken)
				'    ENDIF',										// 13
				'    IFN 0',										// 14
				'    call m_active3',								// 15
				'    ENDIF',										// 16
				'    IF 0',											// 17
				'    call m_dim4',									// 18: inactive
				'    ENDIF'											// 19
			].join('\n')
		});
		assert.deepEqual(p.getReportableUnresolved().map(r => r.written).sort(), ['m_active1', 'm_active2', 'm_active3']);
		assert.deepEqual(p.getInactiveLines(filePath('main.asm')), [5, 8, 12, 18]);
	});

	test('IF with constants (EQU, DEFL), also of an included file and in a module', () => {
		const p = makeProject({
			'main.asm': [
				'    DEVICE ZXSPECTRUM48',							// 0
				'level   equ 3',									// 1
				'step    = 1',										// 2
				'step    = step + 1',								// 3
				'    include "inc.asm"',							// 4
				'    IF level > 2 && step == 2',					// 5
				'    call m_active1',								// 6
				'    ELSE',											// 7
				'    call m_dim1',									// 8: inactive
				'    ENDIF',										// 9
				'    IF level < 2',									// 10
				'    call m_dim2',									// 11: inactive
				'    ENDIF',										// 12
				'    MODULE m',										// 13
				'local   equ 2',									// 14
				'    IF local == 2 && level == 3',					// 15
				'    call m_active2',								// 16
				'    ENDIF',										// 17
				'    IF local == 3',								// 18
				'    call m_dim3',									// 19: inactive
				'    ENDIF',										// 20
				'    ENDMODULE'										// 21
			].join('\n'),
			'inc.asm': [
				'    IF level == 3',								// 0
				'    call m_in_inc',								// 1
				'    ELSE',											// 2
				'    call m_dim_in_inc',							// 3: inactive
				'    ENDIF'											// 4
			].join('\n')
		});
		assert.deepEqual(p.getReportableUnresolved().map(r => r.written).sort(), ['m_active1', 'm_active2', 'm_in_inc']);
		assert.deepEqual(p.getInactiveLines(filePath('main.asm')), [8, 11, 19]);
		assert.deepEqual(p.getInactiveLines(filePath('inc.asm')), [3]);
	});

	test('IF in DUP/REPT/WHILE: what the loop changes is not known, the body runs many times (sjasmplus 1.24.0 assembles the ELSE branch in the 2nd and 3rd pass)', () => {
		const p = makeProject({
			'main.asm': [
				'    DEVICE ZXSPECTRUM48',							// 0
				'cnt     = 0',										// 1
				'    DUP 3',										// 2
				'    IF cnt == 0',									// 3: true in the first pass only
				'    nop',											// 4
				'    ELSE',											// 5
				'    call in_dup',									// 6: runs in the 2nd and 3rd pass
				'    ENDIF',										// 7
				'cnt     = cnt + 1',								// 8
				'    EDUP',											// 9
				'n       = 0',										// 10
				'    REPT 2',										// 11
				'    IFN n',										// 12
				'    call in_rept',									// 13
				'    ENDIF',										// 14
				'n       = 1',										// 15
				'    ENDR',											// 16
				'w       = 0',										// 17
				'    WHILE w < 2',									// 18
				'    IF w == 0',									// 19
				'    nop',											// 20
				'    ELSEIF w == 1',								// 21
				'    call in_while',								// 22
				'    ENDIF',										// 23
				'w       = w + 1',									// 24
				'    ENDW',											// 25
				'in_dup',											// 26
				'in_rept',											// 27
				'in_while'											// 28
			].join('\n')
		});
		assert.deepEqual(p.getInactiveLines(filePath('main.asm')), [], 'nothing is dimmed: each branch runs in some pass');
	});

	test('IF in a loop: what cannot change is still known (numbers, EQU), what can change is not (DEFL, DEFINE)', () => {
		const p = makeProject({
			'main.asm': [
				'    DEVICE ZXSPECTRUM48',							// 0
				'fixed   equ 1',									// 1
				'var     = 1',										// 2
				'    DEFINE D 1',									// 3
				'    DUP 2',										// 4
				'    IF fixed == 2',								// 5: EQU: false in every pass
				'    call never_equ',								// 6
				'    ENDIF',										// 7
				'    IF 1 == 2',									// 8: a number
				'    call never_number',							// 9
				'    ENDIF',										// 10
				'    IF var == 2',									// 11: DEFL: it could change in the loop
				'    call maybe_defl',								// 12
				'    ENDIF',										// 13
				'    IF D == 2',									// 14: DEFINE: the same
				'    call maybe_define',							// 15
				'    ENDIF',										// 16
				'    EDUP',											// 17
				'    IF var == 2',									// 18: after the loop it is known again
				'    call after_loop',								// 19
				'    ENDIF'											// 20
			].join('\n')
		});
		// the bodies of the conditions that are false in every pass (6, 9) and the one after the loop (19)
		assert.deepEqual(p.getInactiveLines(filePath('main.asm')), [6, 9, 19]);
	});

	test('IF after an INCLUDE that is not found: the values of DEFL and DEFINE are forgotten (the file may change them), EQU stays', () => {
		const p = makeProject({
			'main.asm': [
				'    DEVICE ZXSPECTRUM48',							// 0
				'fixed   equ 1',									// 1
				'var     = 1',										// 2
				'    DEFINE D 1',									// 3
				'    INCLUDE "not_here.asm"',						// 4
				'    IF fixed == 2',								// 5: still false
				'    call never_equ',								// 6
				'    ENDIF',										// 7
				'    IF var == 2',									// 8: the file may have set it
				'    call maybe_defl',								// 9
				'    ENDIF',										// 10
				'    IF D == 2',									// 11: the same
				'    call maybe_define',							// 12
				'    ENDIF'											// 13
			].join('\n')
		});
		assert.deepEqual(p.getInactiveLines(filePath('main.asm')), [6], 'only the body of the EQU condition');
	});

	test('the value of a constant (EQU, DEFL) is known per definition, when it is certain', () => {
		const p = makeProject({
			'main.asm': [
				'    DEVICE ZXSPECTRUM48',							// 0
				'SCREEN  equ #4000',								// 1
				'ATTRS   equ SCREEN + #1800',						// 2: from another constant
				'COUNT   equ ATTRS - SCREEN',						// 3
				'v       = 5',										// 4
				'v       = v * 2',									// 5: the same name, another definition and value
				'unk     equ some_label',							// 6: not a constant
				'text    equ "AB"',									// 7: a string: no value is shown
				'    DUP 2',										// 8
				'inloop  = 1',										// 9: runs twice
				'    EDUP',											// 10
				'    IF unknown_label',								// 11
				'inbranch equ 4',									// 12: it may not run
				'    ENDIF',										// 13
				'neg     equ -1',									// 14
				'big     equ #12345678'									// 15
			].join('\n')
		});
		const value = (name: string, nth = 0) => {
			const def = p.getDefinitions('L:' + name)[nth];
			return def && p.getConstantValue(def);
		};
		assert.equal(value('SCREEN'), 0x4000);
		assert.equal(value('ATTRS'), 0x5800);
		assert.equal(value('COUNT'), 0x1800);
		assert.equal(value('v', 0), 5, 'the first definition of v');
		assert.equal(value('v', 1), 10, 'the second definition of v');
		for (const name of ['unk', 'text', 'inloop', 'inbranch'])
			assert.equal(value(name), undefined, name);
		assert.equal(value('neg'), -1);
		assert.equal(value('big'), 0x12345678);
	});

	test('the value of a constant: not shown if the definition has another value in another program', () => {
		const files = (x2: string) => ({
			'a.asm': ['    DEVICE ZXSPECTRUM48', 'X       equ 1', '    INCLUDE "inc.asm"'].join('\n'),
			'b.asm': ['    DEVICE ZXSPECTRUM48', `X       equ ${x2}`, '    INCLUDE "inc.asm"'].join('\n'),
			'inc.asm': 'c       equ X + 1'
		});
		const valueOfC = (x2: string) => {
			const p = makeProject(files(x2));
			const defs = p.getDefinitions('L:c');
			assert.equal(defs.length, 1);
			return p.getConstantValue(defs[0]);
		};
		assert.equal(valueOfC('1'), 2, 'the same value in both programs');
		assert.equal(valueOfC('5'), undefined, 'another value in the second program');
	});

	test('IF: a value that is not certain is not known (unknown branch, loop, macro, DEFINE+, Lua, macro parameter)', () => {
		const p = makeProject({
			'main.asm': [
				'    DEVICE ZXSPECTRUM48',							// 0
				'    IF unknown_label',								// 1: not known
				'x       equ 1',									// 2
				'    ELSE',											// 3
				'x       equ 2',									// 4
				'    ENDIF',										// 5
				'    IF x == 2',									// 6: depends on the branch above
				'    call m_branch',								// 7
				'    ENDIF',										// 8
				'cnt     = 0',										// 9
				'    DUP 3',										// 10
				'cnt     = cnt + 1',								// 11: runs three times
				'    EDUP',											// 12
				'    IF cnt == 3',									// 13
				'    call m_loop',									// 14
				'    ENDIF',										// 15
				'    DEFINE D 1',									// 16
				'    DEFINE+ D 2',									// 17
				'    IF D == 1',									// 18
				'    call m_plus',									// 19
				'    ENDIF',										// 20
				'    DEFINE L 1',									// 21
				'    LUA',											// 22
				'    sj.insert_define("L", "2")',					// 23
				'    ENDLUA',										// 24
				'    IF L == 1',									// 25
				'    call m_lua',									// 26
				'    ENDIF',										// 27
				'    MACRO setd',									// 28
				'    DEFINE FROM_MACRO 1',							// 29
				'    ENDM',											// 30
				'    setd',											// 31
				'    IF FROM_MACRO == 2',							// 32
				'    call m_macro',									// 33
				'    ENDIF',										// 34
				'    DEFINE tag 1',									// 35
				'    MACRO usetag tag',								// 36
				'    IF tag == 2',									// 37: the parameter, not the define
				'    call m_param',									// 38
				'    ENDIF',										// 39
				'    ENDM',											// 40
				'    usetag 2'										// 41
			].join('\n')
		});
		// Nothing is known: every block counts as assembled, as before ("unknown_label" is not defined anywhere;
		// the call in the macro body is not reported, but it would be dimmed if the define "tag" were taken for the parameter)
		assert.deepEqual(p.getReportableUnresolved().map(r => r.written).sort(), ['m_branch', 'm_loop', 'm_lua', 'm_macro', 'm_plus', 'unknown_label']);
		assert.deepEqual(p.getInactiveLines(filePath('main.asm')), []);
	});

	test('defines of the command line with a value (-DNAME=VALUE, -DNAME is 1) decide the conditions', () => {
		const p = makeProject({
			'main.asm': [
				'    DEVICE ZXSPECTRUM48',							// 0
				'    IF LEVEL == 3 && FLAG == 1',					// 1
				'    call m_active1',								// 2
				'    ELSE',											// 3
				'    call m_dim1',									// 4: inactive
				'    ENDIF',										// 5
				'    IF LEVEL == 2',								// 6
				'    call m_dim2',									// 7: inactive
				'    ENDIF',										// 8
				'    IF NAME == "tap" || SUM == 5',					// 9
				'    call m_active2',								// 10
				'    ENDIF',										// 11
				'    IF SUM == 6',									// 12: -DSUM=2+3, the text is put in
				'    call m_dim3',									// 13: inactive
				'    ENDIF',										// 14
				'    IFDEF LEVEL',									// 15
				'    call m_active3',								// 16: LEVEL is defined, not "LEVEL=3"
				'    ENDIF',										// 17
				'    IFDEF NOT_GIVEN',								// 18
				'    call m_dim4',									// 19: inactive
				'    ENDIF'											// 20
			].join('\n')
		});
		p.setOptions({defines: ['LEVEL=3', 'FLAG', 'NAME="tap"', 'SUM=2+3']});
		assert.deepEqual(p.getReportableUnresolved().map(r => r.written).sort(), ['m_active1', 'm_active2', 'm_active3']);
		assert.deepEqual(p.getInactiveLines(filePath('main.asm')), [4, 7, 13, 19]);
	});

	test('IF: what a block that does not run defines does not count', () => {
		const p = makeProject({
			'main.asm': [
				'    DEVICE ZXSPECTRUM48',							// 0
				'    DEFINE MODE 1',								// 1
				'val     equ 5',									// 2
				'    IF MODE == 2',									// 3
				'    DEFINE MODE 3',								// 4: does not run
				'val2    equ 9',									// 5
				'    ENDIF',										// 6
				'    IF MODE == 1',									// 7
				'    call m_active',								// 8
				'    ELSE',											// 9
				'    call m_dim',									// 10: inactive
				'    ENDIF'											// 11
			].join('\n')
		});
		assert.deepEqual(p.getReportableUnresolved().map(r => r.written), ['m_active']);
		assert.deepEqual(p.getInactiveLines(filePath('main.asm')), [4, 5, 10]);
	});

	test('fragments not included by a program are not reported', () => {
		const p = makeProject({
			'main.asm': '    DEVICE ZXSPECTRUM48\n    include "used.asm"\n    call missing_in_main',
			'used.asm': '    call missing_in_used',
			'fragment.asm': '    call missing_in_fragment'
		});
		assert.deepEqual(p.getReportableUnresolved().map(r => r.written).sort(), ['missing_in_main', 'missing_in_used']);
		// Without any program everything is reported
		const q = makeProject({'a.asm': '    call missing_a'});
		assert.deepEqual(q.getReportableUnresolved().map(r => r.written), ['missing_a']);
	});

	test('a file walked twice: a reference is reported if one walk assembles it', () => {
		// Included twice, the first time in a block that is not assembled: sjasmplus reports the second
		let p = makeProject({
			'main.asm': '    DEVICE ZXSPECTRUM48\n    IFDEF NOPE\n    include "part.asm"\n    ENDIF\n    include "part.asm"',
			'part.asm': '    call missing'
		});
		assert.deepEqual(p.getReportableUnresolved().map(r => r.written), ['missing']);
		// The block is assembled in the second inclusion only
		p = makeProject({
			'main.asm': '    DEVICE ZXSPECTRUM48\n    include "part.asm"\n    DEFINE MODE2\n    include "part.asm"',
			'part.asm': '    IFDEF MODE2\n    call missing\n    ENDIF'
		});
		assert.deepEqual(p.getReportableUnresolved().map(r => r.written), ['missing']);
		// The same with IF, when its condition is known
		p = makeProject({
			'main.asm': '    DEVICE ZXSPECTRUM48\nMODE DEFL 1\n    include "part.asm"\nMODE DEFL 2\n    include "part.asm"',
			'part.asm': '    IF MODE == 2\n    call missing\n    ENDIF'
		});
		assert.deepEqual(p.getReportableUnresolved().map(r => r.written), ['missing']);
		// Not assembled in any walk: not reported
		p = makeProject({
			'main.asm': '    DEVICE ZXSPECTRUM48\n    IFDEF NOPE\n    include "part.asm"\n    include "part.asm"\n    ENDIF',
			'part.asm': '    call missing'
		});
		assert.deepEqual(p.getReportableUnresolved().map(r => r.written), []);
	});

	test('a file shared by two programs: the report does not depend on the order of the files', () => {
		// Only d.asm assembles the call (sjasmplus: d.asm fails, c.asm does not), with IFDEF and with IF
		for (const [cDefine, dDefine, condition] of [['', '    DEFINE M\n', 'IFDEF M'], ['M EQU 1\n', 'M EQU 2\n', 'IF M == 2']]) {
			const files: {[name: string]: string} = {
				'c.asm': '    DEVICE ZXSPECTRUM48\n' + cDefine + '    include "shared.asm"',
				'd.asm': '    DEVICE ZXSPECTRUM48\n' + dDefine + '    include "shared.asm"',
				'shared.asm': '    ' + condition + '\n    call missing\n    ENDIF'
			};
			for (const order of [['c.asm', 'd.asm', 'shared.asm'], ['d.asm', 'c.asm', 'shared.asm'], ['shared.asm', 'c.asm', 'd.asm']]) {
				const p = makeProject(Object.fromEntries(order.map(f => [f, files[f]])));
				assert.deepEqual(p.getReportableUnresolved().map(r => r.written), ['missing'], condition + ': ' + order.join(' '));
			}
		}
	});

	test('INCLUDE casing on a case-insensitive file system', function() {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sjasmplus-case-'));
		try {
			const sharedDir = path.join(dir, 'Shared');
			fs.mkdirSync(sharedDir);
			const includeFile = path.join(sharedDir, 'Defs.INC');
			const writtenInclude = path.join(dir, 'shared', 'defs.inc');
			fs.writeFileSync(includeFile, 'VALUE EQU 1\n');
			if (!fs.existsSync(writtenInclude))
				this.skip();
			const mainFile = path.join(dir, 'Main.ASM');
			const project = new Project({
				includePaths: [dir],
				readFile: file => {
					try {
						return fs.readFileSync(file, 'utf8');
					}
					catch {
						return undefined;
					}
				}
			});
			project.setFile(mainFile, '    DEVICE ZXSPECTRUM48\n    include \'shared/defs.inc\'\n    ld a,VALUE\n');
			project.setFile(includeFile, 'VALUE EQU 1\n');
			project.update();
			const defs = project.getDefinitions('L:VALUE');
			const actual = defs.find(d => fs.realpathSync.native(d.file) === fs.realpathSync.native(includeFile));
			assert.ok(actual, 'definition at the real include path');
			assert.equal(defs.length, 1, defs.map(d => d.file).join('\n'));
			assert.equal(project.getReferencesToDefinition(actual!).length, 1);
		}
		finally {
			fs.rmSync(dir, {recursive: true, force: true});
		}
	});

	test('update after change', () => {
		const p = makeProject({'main.asm': 'lbl: nop\n jp lbl'});
		assert.equal(p.getReferences('L:lbl').length, 1);
		p.setFile(filePath('main.asm'), 'lbl: nop\n jp lbl\n jp lbl');
		assert.equal(p.getReferences('L:lbl').length, 2);
		p.removeFile(filePath('main.asm'));
		assert.equal(p.getReferences('L:lbl').length, 0);
	});
});


suite('sjasm project: values that code we do not see may change', () => {

	test('an INCLUDE in a macro and Lua that assembles lines make the values unknown', () => {
		// The IF would be false with the old value of x; sjasmplus assembles the block
		for (const change of ['    MACRO setx\n    include "setx.inc"\n    ENDM\n    setx', '    LUA ALLPASS\n    sj.parse_line("x = 0")\n    ENDLUA', '    LUA ALLPASS\n    _pl("x = 0")\n    ENDLUA']) {
			const p = makeProject({'main.asm': '    DEVICE ZXSPECTRUM48\nx = 1\n' + change + '\n    IF x == 0\n    call missing\n    ENDIF', 'setx.inc': 'x = 0'});
			assert.deepEqual(p.getReportableUnresolved().map(r => r.written), ['missing'], change);
		}
	});

	/** The lines after 'before' that are taken as not assembled: "IF x" with a block, x is 0 before. */
	const dimmed = (before: string, name = 'x') => {
		const text = '    DEVICE ZXSPECTRUM48\nx = 0\n    DEFINE d 0\n' + before + '\n    IF ' + name + '\n    nop\n    ENDIF';
		return makeProject({'main.asm': text}).getInactiveLines(filePath('main.asm')).length;
	};

	test('a macro that changes a variable it gets as an argument', () => {
		assert.equal(dimmed(''), 1);
		assert.equal(dimmed('    MACRO bump name\nname = name+1\n    ENDM\n    bump x'), 0);
		assert.equal(dimmed('    MACRO bump name\n@name = 1\n    ENDM\n    bump x'), 0);
		assert.equal(dimmed('    MACRO bump name\n!name = 1\n    ENDM\n    bump x'), 0);
		assert.equal(dimmed('    MACRO bump name\nname = 1\n    ENDM\n    bump @x'), 0);
		assert.equal(dimmed('    MACRO inner n\nn = 1\n    ENDM\n    MACRO outer n\n    inner n\n    ENDM\n    outer x'), 0);
		assert.equal(dimmed('gb_x = 0\n    MACRO bump tag\ntag_x = 1\n    ENDM\n    bump gb', 'gb_x'), 0);
		// Another variable, or no parameter in the name: x is still known
		assert.equal(dimmed('y = 0\n    MACRO bump name\nname = name+1\n    ENDM\n    bump y'), 1);
		assert.equal(dimmed('    MACRO bump name\nother = name\n    ENDM\n    bump x'), 1);
	});

	test('Lua that changes a variable or a define', () => {
		const lua = (code: string) => '    LUA ALLPASS\n' + code + '\n    ENDLUA';
		assert.equal(dimmed(lua('sj.insert_label("x", 1, false, true)')), 0);
		assert.equal(dimmed(lua('sj.insert_label("y", 1)')), 1);
		// The name is not written there
		assert.equal(dimmed(lua('local n = "x"\nsj.insert_label(n, 1, false, true)')), 0);
		assert.equal(dimmed(lua('sj.insert_define(n, "1")'), 'd'), 0);
		assert.equal(dimmed(lua('sj.insert_define("d" .. "", "1")'), 'd'), 0);
		assert.equal(dimmed(lua('local set = sj.insert_define\nset("d", "1")'), 'd'), 0);
		assert.equal(dimmed(lua('-- sj.insert_define(n, "1")'), 'd'), 1);
		// In the body of a macro that is used, not of one that is not
		const macro = (code: string) => '    MACRO m\n' + lua(code) + '\n    ENDM\n';
		assert.equal(dimmed(macro('sj.insert_define("d", "1")') + '    m', 'd'), 0);
		assert.equal(dimmed(macro('_pl("x = 1")') + '    m'), 0);
		assert.equal(dimmed(macro('_pl("x = 1")')), 1);
	});

	test('Lua functions that change the program where they are called', () => {
		const text = (call: string) => [
			'    DEVICE ZXSPECTRUM48', '    LUA ALLPASS', 'function set(n) sj.insert_define(n, "1") end', '    ENDLUA',
			'    DEFINE d 0', '    LUA ALLPASS', call, '    ENDLUA', '    IF d', '    nop', '    ENDIF'].join('\n');
		assert.deepEqual(makeProject({'main.asm': text('set("d")')}).getInactiveLines(filePath('main.asm')), []);
		assert.deepEqual(makeProject({'main.asm': text('print(math.floor(5))')}).getInactiveLines(filePath('main.asm')), [9]);
		const included = text('set("d")').replace(/function.*/, '').replace('    LUA ALLPASS\n\n    ENDLUA', '    INCLUDELUA "f.lua"');
		assert.deepEqual(makeProject({'main.asm': included}).getInactiveLines(filePath('main.asm')), []);
	});

	test('a label of the module hides a constant outside of it', () => {
		const lines = (module: string, after = '') => makeProject({'main.asm':
			'    DEVICE ZXSPECTRUM48\nx EQU 0\n    MODULE m\n' + module + '\n    IF x\n    nop\n    ENDIF\n' + after + '\n    ENDMODULE'}).getInactiveLines(filePath('main.asm'));
		assert.deepEqual(lines(''), [5]);
		assert.deepEqual(lines('x: nop'), []);
		assert.deepEqual(lines('    STRUCT x\nf byte\n    ENDS'), []);
		assert.deepEqual(lines('', 'x: nop'), []);
		assert.deepEqual(lines('', 'x EQU 1'), []);
		assert.deepEqual(lines('y: nop'), [5]);
		// Another program that has such a label does not matter
		const two = makeProject({
			'a.asm': '    DEVICE ZXSPECTRUM48\nx EQU 0\n    MODULE m\n    IF x\n    nop\n    ENDIF\n    ENDMODULE',
			'b.asm': '    DEVICE ZXSPECTRUM48\n    MODULE m\nx: nop\n    ENDMODULE'
		});
		assert.deepEqual(two.getInactiveLines(filePath('a.asm')), [4]);
	});
});


suite('sjasm project: the value of a constant made of a string', () => {

	test('is not shown, also through a define', () => {
		const p = makeProject({'main.asm': '    DEFINE S "ab"\nX EQU S\nY EQU "ab"\nZ EQU 2+3'});
		const value = (name: string) => p.getConstantValue(p.getAllDefinitions().find(d => d.name === name)!);
		assert.deepEqual([value('X'), value('Y'), value('Z')], [undefined, undefined, 5]);
	});
});


suite('sjasm project: quick fix candidates', () => {

	test('only labels of the program that reports the reference', () => {
		const H = '    DEVICE ZXSPECTRUM48\n';
		const other = makeProject({'main.asm': H + '    call prnt', 'other.asm': H + 'print: ret'});
		assert.deepEqual(other.suggestLabels(filePath('main.asm'), 1, 'prnt'), []);
		const own = makeProject({'main.asm': H + 'print: ret\n    call prnt', 'other.asm': H + 'prinx: ret'});
		assert.deepEqual(own.suggestLabels(filePath('main.asm'), 2, 'prnt'), ['print']);
		// A fragment may be included by any program
		const fragment = makeProject({'frag.asm': '    call prnt', 'other.asm': H + 'print: ret'});
		assert.deepEqual(fragment.suggestLabels(filePath('frag.asm'), 0, 'prnt'), ['print']);
		// A label in a block that is not assembled is not one the program has
		const inactive = makeProject({'main.asm': H + '    IFDEF NOPE\nprint: ret\n    ENDIF\n    call prnt'});
		assert.deepEqual(inactive.suggestLabels(filePath('main.asm'), 4, 'prnt'), []);
	});
});


suite('sjasm project: labels that sjasmplus has without a definition', () => {

	test('relocate_count and relocate_size, IFUSED and IFNUSED of an absent label', () => {
		const p = makeProject({'main.asm': '    DEVICE ZXSPECTRUM48\n    RELOCATE_START\n    RELOCATE_TABLE\n    RELOCATE_END\n    dw relocate_count, relocate_size\n    IFNUSED nolabel\n    nop\n    ENDIF\n    IFUSED other\n    ENDIF'});
		assert.deepEqual(p.getReportableUnresolved().map(r => r.written), []);
	});
});


suite('sjasm project: a define as the operator of a line', () => {

	test('the text of the define is the statement', () => {
		const p = makeProject({
			'main.asm': '    DEVICE ZXSPECTRUM48\n    DEFINE READ INCLUDE\n    DEFINE CLEAR xor a\n    READ "lib.inc"\n    CLEAR\n    call libfn',
			'lib.inc': 'libfn: ret'
		});
		assert.deepEqual(p.getReportableUnresolved().map(r => r.written), []);
		assert.equal(refKey(p, 'main.asm', 5, 'libfn'), 'L:libfn');
		// lib.inc is included, not a root of its own
		assert.equal(p.getDefinitions('L:libfn').length, 1);
		assert.equal(refKey(p, 'main.asm', 3, 'READ'), 'D:READ');
	});

	test('a define of a save directive makes the file a program', () => {
		// Without the define the file is a fragment and its labels are not reported
		// (with another program in the project: with none, every file counts)
		const p = makeProject({'main.asm': '    DEFINE sb savebin\n    sb "a.bin", 0, 1\n    call missing', 'other.asm': '    DEVICE ZXSPECTRUM48'});
		assert.deepEqual(p.getReportableUnresolved().map(r => r.written), ['missing']);
	});

	test('the operands in the text of the define', () => {
		const reported = (main: string) => makeProject({
			'main.asm': '    DEVICE ZXSPECTRUM48\n' + main, 'lib.inc': 'inlib: ret'
		}).getReportableUnresolved().map(r => r.written);
		assert.deepEqual(reported('    DEFINE LIB INCLUDE <lib.inc>\n    LIB\n    jp inlib'), []);
		assert.deepEqual(reported('    DEFINE LIB INCLUDE "lib.inc"\n    LIB\n    jp inlib'), []);
		// Arguments of a macro in the text, and the rest of the line after it
		const macro = '    MACRO mk tag, other\ntag_exit: nop\nother_exit: nop\n    ENDM\n';
		assert.deepEqual(reported(macro + '    DEFINE DO mk gb,\n    DO hl2\n    jp gb_exit\n    jp hl2_exit\n    jp tag_none'), ['tag_none']);
		// A define that defines
		const p = makeProject({'main.asm': '    DEVICE ZXSPECTRUM48\n    DEFINE SETF DEFINE FOO 0\n    SETF\n    IFDEF FOO\n    call missing\n    ENDIF'});
		assert.deepEqual(p.getReportableUnresolved().map(r => r.written), ['missing']);
		// The file is included, not a root of its own
		const included = makeProject({'main.asm': '    DEVICE ZXSPECTRUM48\n    DEFINE LIB INCLUDE <lib.inc>\n    LIB', 'lib.inc': 'inlib: ret'});
		assert.equal(included.getDefinitions('L:inlib').length, 1);
		assert.deepEqual(included.occurrencesInFile(filePath('lib.inc')).map(o => o.roots), [[0]]);
	});

	test('places in the line: the operands where they are, the text of the define at its name', () => {
		const p = makeProject({'main.asm': [
			'    DEVICE ZXSPECTRUM48',					// 0
			'func: ret',								// 1
			'    DEFINE CALLX call func',				// 2
			'    DEFINE LDHL ld hl,',					// 3
			'    DEFINE AGAIN CALLX',					// 4
			'    CALLX',								// 5
			'here: LDHL func : LDHL here',				// 6
			'    AGAIN'									// 7
		].join('\n')});
		const at = (line: number) => p.occurrencesInFile(filePath('main.asm')).filter(o => o.line === line && !o.isDef && o.key)
			.map(o => `${o.start}-${o.end} ${o.key}${o.fromDefine ? ' from ' + o.fromDefine : ''}`).sort();
		assert.deepEqual(p.getReportableUnresolved().map(r => r.written), []);
		assert.deepEqual(at(5), ['4-9 D:CALLX', '4-9 L:func from D:CALLX']);
		assert.deepEqual(at(6), ['11-15 L:func', '18-22 D:LDHL', '23-27 L:here', '6-10 D:LDHL']);
		assert.deepEqual(at(7), ['4-9 D:AGAIN', '4-9 D:CALLX from D:AGAIN', '4-9 L:func from D:CALLX']);
		// The DEFINE has the name in its text
		assert.ok(p.occurrencesInFile(filePath('main.asm')).filter(o => o.fromDefine).every(o => p.isInDefineText(o)));
	});

	test('a define that names itself is not followed forever', () => {
		const p = makeProject({'main.asm': '    DEVICE ZXSPECTRUM48\n    DEFINE LOOP LOOP\n    LOOP'});
		assert.deepEqual(p.getReportableUnresolved().map(r => r.written), []);
	});
});


suite('sjasm project: defines in the sub-words of a name', () => {
	const reported = (p: Project) => p.getReportableUnresolved().map(r => `${r.line}:${r.written}`);

	test('a define between underscores is put in, as sjasmplus does', () => {
		const p = makeProject({'main.asm': '    DEVICE ZXSPECTRUM48\n    DEFINE PFX game\n    DEFINE N 5\n    DEFINE M 6\nPFX_start: nop\n    jp game_start\n    ld a,N_M\n    jp PFX_start'});
		assert.deepEqual(reported(p), []);
		assert.equal(refKey(p, 'main.asm', 5, 'game_start'), 'L:game_start');
		assert.equal(refKey(p, 'main.asm', 7, 'PFX_start'), 'L:game_start');
	});

	test('every kind of definition gets the define, also with a prefix and in a macro', () => {
		// As in the symbol table of sjasmplus 1.24.1
		const p = makeProject({'main.asm': [
			'    DEVICE ZXSPECTRUM48',			// 0
			'    DEFINE x 5',					// 1
			'    DEFINE PFX game',				// 2
			'main:',							// 3
			'.row_x: nop',						// 4
			'    jp .row_x',					// 5
			'    jp main.row_x',				// 6
			'    jp main.row_5',				// 7
			'@glob_x: nop',						// 8
			'    jp @glob_x',					// 9
			'    jp glob_5',					// 10
			'!keep_x: nop',						// 11
			'    jp keep_5',					// 12
			'    MACRO mk',						// 13
			'PFX_loop: nop',					// 14
			'    jp PFX_loop',					// 15
			'    ENDM',							// 16
			'    mk',							// 17
			'    jp PFX_loop',					// 18
			'    jp game_loop',					// 19
			'    STRUCT PFX_s',					// 20
			'f_x byte',							// 21
			'    ENDS',							// 22
			'v PFX_s',							// 23
			'    ld a,(v.f_x)',					// 24
			'    ld a,PFX_s',					// 25
			'    PFX_s',						// 26
			'    MODULE m_x',					// 27
			'in_x: nop',						// 28
			'    ENDMODULE',					// 29
			'    jp m_5.in_x'					// 30
		].join('\n')});
		assert.deepEqual(reported(p), []);
		assert.equal(refKey(p, 'main.asm', 5, '.row_x'), 'L:main.row_5');
		assert.equal(refKey(p, 'main.asm', 6, 'main.row_x'), 'L:main.row_5');
		assert.equal(refKey(p, 'main.asm', 9, '@glob_x'), 'L:glob_5');
		assert.equal(refKey(p, 'main.asm', 15, 'PFX_loop'), 'L:game_loop');
		assert.equal(refKey(p, 'main.asm', 18, 'PFX_loop'), 'L:game_loop');
		assert.equal(refKey(p, 'main.asm', 24, 'v.f_x'), 'L:v.f_5');
		assert.equal(refKey(p, 'main.asm', 26, 'PFX_s'), 'L:game_s');
		assert.equal(refKey(p, 'main.asm', 30, 'm_5.in_x'), 'L:m_5.in_5');
	});

	test('a macro parameter and a define in the same name', () => {
		const p = makeProject({'main.asm': '    DEVICE ZXSPECTRUM48\n    DEFINE x 5\n    MACRO m tag\ntag_x: nop\n    ENDM\n    m gb\n    jp gb_5\n    jp gb_x'});
		assert.deepEqual(reported(p), []);
		assert.equal(refKey(p, 'main.asm', 6, 'gb_5'), 'L:gb_5');
	});

	test('a name whose define is not known stays a reference, and is not reported', () => {
		// The index of a DUP is a variable for sjasmplus: it is put into no name
		const loop = makeProject({'main.asm': '    DEVICE ZXSPECTRUM48\n    DUP 2, i\n    db i\n    EDUP\ntile_i: nop\n    jp tile_i\n    jp none_i'});
		assert.equal(refKey(loop, 'main.asm', 5, 'tile_i'), 'L:tile_i');
		assert.equal(loop.getReferences('L:tile_i').length, 1);
		assert.deepEqual(reported(loop), ['6:none_i']);
		const lua = makeProject({'main.asm': '    DEVICE ZXSPECTRUM48\n    LUA ALLPASS\n    sj.insert_define("x", "5")\n    ENDLUA\nlab_x: nop\n    jp lab_x\n    jp lab_5'});
		assert.equal(refKey(lua, 'main.asm', 5, 'lab_x'), 'L:lab_x');
		// Not a name after the substitution
		const number = makeProject({'main.asm': '    DEVICE ZXSPECTRUM48\n    DEFINE N 5\n    DEFINE M 6\n    ld a,N_M'});
		assert.deepEqual(reported(number), []);
	});

	test('IF EXIST of a name with a define guards its uses', () => {
		const p = makeProject({'main.asm': '    DEVICE ZXSPECTRUM48\n    DEFINE PFX game\n    IF EXIST PFX_x\n    call PFX_x\n    ENDIF\n    call PFX_x'});
		assert.deepEqual(reported(p), ['5:PFX_x']);
	});

	test('--syntax=s: whole words only', () => {
		const p = makeProject({'main.asm': '    DEVICE ZXSPECTRUM48\n    OPT --syntax=s\n    DEFINE PFX game\nPFX_start: nop\n    jp game_start'});
		assert.deepEqual(reported(p), ['4:game_start']);
	});
});


suite('sjasm project: a label that the program does not have', () => {
	const reported = (p: Project) => p.getReportableUnresolved().map(r => `${r.line}:${r.written}`);
	const H = '    DEVICE ZXSPECTRUM48\n';

	test('a label only in a block that is not assembled is not found', () => {
		const p = makeProject({'main.asm': H + '    IFDEF NOPE\nprint: ret\n    ENDIF\n    call print'});
		assert.deepEqual(reported(p), ['4:print']);
		assert.equal(refKey(p, 'main.asm', 4, 'print'), 'L:print');
	});

	test('a label only in another program is not found', () => {
		const p = makeProject({'main.asm': H + '    call print', 'other.asm': H + 'print: ret'});
		assert.deepEqual(reported(p), ['1:print']);
	});

	test('a fragment, or a program with code we cannot see, is not judged', () => {
		// The fragment is included by a program we do not see
		assert.deepEqual(reported(makeProject({'frag.asm': '    call print', 'other.asm': H + 'print: ret'})), []);
		// An INCLUDE that is not found, in a macro, Lua that assembles lines
		for (const unseen of ['    include "nothere.asm"', '    MACRO inc\n    include "lib.asm"\n    ENDM\n    inc', '    LUA ALLPASS\n    sj.parse_line("print: ret")\n    ENDLUA', '    LUA ALLPASS\n    _pl("print: ret")\n    ENDLUA'])
			assert.deepEqual(reported(makeProject({'main.asm': H + unseen + '\n    call print', 'other.asm': H + 'print: ret', 'lib.asm': 'print: ret'})), [], unseen);
	});

	test('a file included twice in one program: assembled once is enough', () => {
		const p = makeProject({
			'main.asm': H + '    IFDEF NOPE\n    include "lib.asm"\n    ENDIF\n    include "lib.asm"\n    call fn',
			'lib.asm': 'fn: ret'
		});
		assert.deepEqual(reported(p), []);
	});
});


suite('sjasm project: where a reference leads when its assembly has no definition', () => {

	test('to the definitions of the other assemblies', () => {
		const p = makeProject({
			'main.asm': '    DEVICE ZXSPECTRUM48\n    include "lib.asm"\n;   include "variant.asm"\n    ld a,(sys.flag)\n    if exist Option\n    endif',
			'lib.asm': '    module sys\nflag db 0\n    endmodule',
			'variant.asm': 'Option equ 1\n    ld a,(sys.flag)'
		});
		const at = (file: string, line: number, text: string) => p.occurrencesAt(filePath(file), line, p.getLines(filePath(file))![line].indexOf(text) + 1)[0];
		// The variant that is not included uses the module of the program
		const flag = at('variant.asm', 1, 'sys.flag');
		assert.deepEqual(p.getDefinitions(flag.key!, flag.roots), []);
		assert.deepEqual(p.getDefinitionsOrOthers(flag.key!, flag.roots).map(d => path.basename(d.file)), ['lib.asm']);
		// The program asks for a label of the variant
		const option = at('main.asm', 4, 'Option');
		assert.deepEqual(p.getDefinitionsOrOthers(option.key!, option.roots).map(d => path.basename(d.file)), ['variant.asm']);
		// Its own definition only, when it has one
		const own = at('main.asm', 3, 'sys.flag');
		assert.deepEqual(p.getDefinitionsOrOthers(own.key!, own.roots).map(d => path.basename(d.file)), ['lib.asm']);
	});
});


suite('sjasm project: OPT --dirbol in a source', () => {
	const source = [
		'    DEVICE ZXSPECTRUM48',
		'    DEFINE READ INCLUDE',
		'    DEFINE write OUTPUT',
		'    OPT --syntax=abfw --dirbol',
		'org #8000',				// 4: a directive, not a label
		'write "a.bin"',			// 5: a define of a directive, not a label
		'READ "lib.inc"',			// 6
		'    call libfn'
	];

	test('directives and defines of directives at the beginning of a line', () => {
		const p = makeProject({'main.asm': source.join('\n'), 'lib.inc': 'libfn: ret'});
		assert.deepEqual(p.getReportableUnresolved().map(r => r.written), []);
		assert.deepEqual(p.getAllDefinitions().filter(d => d.kind !== 'define').map(d => d.name), ['libfn']);
		assert.equal(refKey(p, 'main.asm', 7, 'libfn'), 'L:libfn');
		assert.equal(refKey(p, 'main.asm', 6, 'READ'), 'D:READ');
	});

	test('without it they are labels', () => {
		const p = makeProject({'main.asm': source.filter((_, i) => i !== 3).join('\n'), 'lib.inc': 'libfn: ret'});
		assert.deepEqual(p.getAllDefinitions().filter(d => d.kind !== 'define').map(d => d.name).sort(), ['READ', 'libfn', 'org', 'write'].sort());
	});
});


suite('sjasm project: a define that opens a string', () => {

	test('the rest of the line is in the string', () => {
		const p = makeProject({'main.asm': '    DEVICE ZXSPECTRUM48\n    DEFINE QUOTE "\n    DISPLAY QUOTE _ __FILE__ contains examples of syntax"\n    DEFINE Q2 \'it\'\'s\'\n    db Q2, missing'});
		assert.deepEqual(p.getReportableUnresolved().map(r => `${r.line}:${r.written}`), ['4:missing']);
	});
});
