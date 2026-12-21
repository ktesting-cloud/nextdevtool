export type LineLookup = (offset: number) => number;

/** Oxc's JavaScript AST offsets index the original UTF-16 string. */
export function indexSourceLines(source: string): LineLookup {
  const starts = [0];
  for (const match of source.matchAll(/\r\n|[\r\n\u2028\u2029]/g)) {
    starts.push(match.index + match[0].length);
  }

  return (offset) => {
    let first = 1;
    let end = starts.length;
    while (first < end) {
      const middle = Math.floor((first + end) / 2);
      if (starts[middle]! <= offset) first = middle + 1;
      else end = middle;
    }
    return first;
  };
}
