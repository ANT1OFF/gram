import * as words from "@gram/contracts/command-words";

import type { CommandIsCut, DescribeCommand, NotAllRead, OwnWords } from "./contract";

export const commandWords: DescribeCommand = words.commandWords;
export const ownWords: OwnWords = words.ownWords;
export const notAllRead: NotAllRead = words.notAllRead;
export const isCut: CommandIsCut = words.isCut;
