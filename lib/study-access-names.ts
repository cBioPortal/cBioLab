// Which studies a request, a document or a page names. Browser-safe: no imports.

/** Those of `studies` whose id `body` holds anywhere, a longer id included: a study too many is one its reader was granted anyway. */
export function namedIn(body: unknown, studies: readonly string[]): string[] {
  const text = typeof body === "string" ? body : JSON.stringify(body) ?? "";
  return studies.filter((s) => text.includes(s));
}

/** whether a body says which study it is about, as every document, spec and draft does under these keys */
export const namesAStudy = (body: unknown): boolean => /\\?"stud(y|ies)\\?"\s*:/.test(typeof body === "string" ? body : JSON.stringify(body) ?? "");
