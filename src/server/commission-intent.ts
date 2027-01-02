// A model tool call proposes a goal, not evidence of what the player asked.
// Accept only a complete imperative with an explicit gain of one. Do not
// normalize, strip embedded characters, or search for a matching substring.
const chinese = /^请?(?:帮我|给我)?只?再?(?:收集|采集|收|挖取|挖|获取) *[一1] *块泥土[。！!.]?$/;
const english = /^(?:please +)?(?:collect|gather|mine|get) +(?:(?:just|only) +)?(?:one|1) +(?:(?:more|additional) +)?dirt(?: +(?:block|item))?(?: +for +me)?[.!]?$/i;

export function singleDirtRequest(question: string): boolean {
  const sentence = question.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '');
  return chinese.test(sentence) || english.test(sentence);
}
