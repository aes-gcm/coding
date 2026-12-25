// The model that the tests of the window talk to: it says and does the same every time. Prints its address.
import { FakeModel } from '../../test/fake-model.mjs';

const m = new FakeModel([
  { when: /fix the total/i, goes: [
    [{ think: 'I look at the file first.' }, { text: 'I look at it.' }, { call: 'Read', args: { file_path: 'cart.js' } }],
    [{ call: 'Edit', args: { file_path: 'cart.js', old_string: 'sum * 2', new_string: 'sum' } }],
    [{ text: 'The total is **right** now.', slow: 5 }],
  ] },
  { when: /count slowly/i, goes: [[{ call: 'Bash', args: { command: 'for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do echo $i; sleep 1; done', description: 'Count' } }], [{ text: 'Counted.' }]] },
  { when: /which one/i, goes: [[{ call: 'AskUserQuestion', args: { questions: [{ question: 'Which database?', header: 'Database', options: [{ label: 'PostgreSQL' }, { label: 'SQLite' }], multiSelect: false }] } }], [{ text: 'I take that one.' }]] },
]);
console.log(await m.listen(0));
