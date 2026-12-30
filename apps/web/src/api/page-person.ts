let person: string | undefined;

/** Who is signed in to this page, by the embedding app's id for them; nobody it knows of on its own. */
export const pagePerson = (): string | undefined => person;

export const setPagePerson = (id: string | undefined): void => {
  person = id;
};
