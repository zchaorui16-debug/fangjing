export function originalTerms(value: string): string[] {
  const text = value.normalize("NFKC").toLowerCase();
  const terms = [...(text.match(/[a-z0-9]+/g) || [])];
  for (const run of text.match(/[\p{Script=Han}]{2,}/gu) || [])
    for (let index = 0; index < run.length - 1; index++)
      terms.push(run.slice(index, index + 2));
  return [...new Set(terms)];
}
