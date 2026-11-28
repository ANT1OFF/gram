/** `owner/repo#N`, or a pull request's URL, as the PR it names. */
export const parsePrRef = (
  text: string,
): { readonly repo: string; readonly number: number } | undefined => {
  const trimmed = text.trim();
  const match =
    /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(trimmed) ??
    /github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/.exec(trimmed);
  return match === null ? undefined : { repo: match[1]!, number: Number(match[2]) };
};
