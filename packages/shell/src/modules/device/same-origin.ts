/** Whether `address` is a web page of `origin`, with no name or password in it. */
export const sameOrigin = (address: string, origin: string): boolean => {
  try {
    const url = new URL(address);
    return (
      url.origin === origin &&
      (url.protocol === "https:" || url.protocol === "http:") &&
      url.username === "" &&
      url.password === ""
    );
  } catch {
    return false;
  }
};
