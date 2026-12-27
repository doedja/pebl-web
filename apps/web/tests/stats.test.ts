import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  combineCsvContents,
  computeColumnStats,
  parseCsvText,
  type ParsedCsv,
} from '../src/lib/stats.ts';

function refParseCsv(raw: string): ParsedCsv {
  const records: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inQuotes) {
      if (ch === '"') {
        if (raw[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') inQuotes = true;
    else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (raw[i + 1] === '\n') i++;
      row.push(field.trim());
      field = '';
      if (row.some((c) => c.length > 0)) records.push(row);
      row = [];
    } else if (ch === '\n') {
      row.push(field.trim());
      field = '';
      if (row.some((c) => c.length > 0)) records.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((c) => c.length > 0)) records.push(row);
  if (records.length === 0) return { headers: [], rows: [] };
  return { headers: records[0], rows: records.slice(1) };
}

describe('DataPage CSV parsing, column stats & combine', () => {
  it('handles empty inputs, blank lines, and header-only CSVs', () => {
    assert.deepEqual(parseCsvText(''), { headers: [], rows: [] });
    assert.deepEqual(parseCsvText('   \n\r\n  \t  '), { headers: [], rows: [] });
    assert.deepEqual(parseCsvText(',,\n""\n  ,  \r\n'), { headers: [], rows: [] });
    assert.deepEqual(parseCsvText('a,b,c'), { headers: ['a', 'b', 'c'], rows: [] });
    assert.deepEqual(parseCsvText('a,b,c\r\n\r\n'), { headers: ['a', 'b', 'c'], rows: [] });
  });

  it('handles quoted commas, escaped quotes, embedded newlines, CRLF/CR, whitespace, BOM, and trailing commas', () => {
    const samples = [
      'sub,note,rt\r\n101,"hello, world",350\r\n102,"say ""hi""",420\r\n',
      'a,b,c\n1,"line1\nline2",3\n4,"line1\r\nline2",6\n',
      ' a , "quoted, ""cell""" , c \n 1 ,  " padded "  , 3 ',
      '\uFEFFsub,rt,note\n1,200,ok\n2,300,\u00A0padded\u00A0\n',
      'a,b,\n1,2,\n3,4,',
      'a,b\r1,2\r\r3,4',
      'a,b\n1,"unterminated quote',
      'a,b\n1,foo"bar,baz"qux',
      'a,b,c\n"","",x\n"","",""\n1,2,3',
    ];

    for (const sample of samples) {
      assert.deepEqual(
        parseCsvText(sample),
        refParseCsv(sample),
        `Mismatch for CSV sample: ${JSON.stringify(sample)}`,
      );
    }
  });

  it('computes accurate descriptive stats with NaN/Infinity/blank/string filtering', () => {
    const csv = [
      'label,rt,odd_col,single_num,mixed',
      'a,100,10,42,1.5',
      'b,200,20,,NaN',
      'c,300,30,text,Infinity',
      'd,400,,,-Infinity',
      'e,bad,40,,2.5',
      'f,,50,,abc',
      'g,500,,,3.5',
    ].join('\n');

    const parsed = parseCsvText(csv);
    const stats = computeColumnStats(parsed);

    // label and single_num (<2 valid numbers) should be excluded
    assert.deepEqual(
      stats.map((s) => s.name),
      ['rt', 'odd_col', 'mixed'],
    );

    const rt = stats[0];
    assert.equal(rt.count, 5);
    assert.equal(rt.mean, 300);
    assert.equal(rt.median, 300);
    assert.equal(rt.min, 100);
    assert.equal(rt.max, 500);
    assert.equal(rt.sd, 158.11);
    assert.deepEqual(rt.values, [100, 200, 300, 400, 500]);

    // Even count median: [10, 20, 30, 40, 50] -> odd 5 -> 30; add a check with even count
    const evenParsed = parseCsvText('x\n10\n2\n8\n4\n');
    const evenStats = computeColumnStats(evenParsed);
    assert.equal(evenStats.length, 1);
    assert.equal(evenStats[0].median, 6);
    assert.equal(evenStats[0].min, 2);
    assert.equal(evenStats[0].max, 10);
    // Preserves original row order in values
    assert.deepEqual(evenStats[0].values, [10, 2, 8, 4]);

    // Empty / <2 rows
    assert.deepEqual(computeColumnStats({ headers: ['a'], rows: [] }), []);
    assert.deepEqual(computeColumnStats({ headers: ['a'], rows: [['1']] }), []);
  });

  it('combines homogeneous, heterogeneous, jagged, and quoted CSVs cleanly', () => {
    assert.equal(combineCsvContents([]), '__source_file\n');

    // Homogeneous fast path (unquoted, identical headers)
    const homo = combineCsvContents([
      { name: 't1/sub1.csv', content: 'sub,rt\n1,250\n1,300\n' },
      { name: 't1/sub2.csv', content: 'sub,rt\n2,400\n2\n' }, // includes jagged row!
    ]);
    assert.equal(
      homo,
      '__source_file,sub,rt\nt1/sub1.csv,1,250\nt1/sub1.csv,1,300\nt1/sub2.csv,2,400\nt1/sub2.csv,2,\n',
    );

    // Heterogeneous headers + quoted cells + comma in source filename
    const hetero = combineCsvContents([
      { name: 'task,1/a.csv', content: 'sub,note,rt\n1,"hello, ""world""",210\n' },
      { name: 'task2/b.csv', content: 'rt,extra,sub\n310,"line1\nline2",2\n' },
    ]);
    const reparsed = parseCsvText(hetero);
    assert.deepEqual(reparsed.headers, ['__source_file', 'sub', 'note', 'rt', 'extra']);
    assert.deepEqual(reparsed.rows, [
      ['task,1/a.csv', '1', 'hello, "world"', '210', ''],
      ['task2/b.csv', '2', '', '310', 'line1\nline2'],
    ]);
  });
});
