import { create } from "zustand";

/**
 * Whether something the person asked for could not load its code. A window left open over a release
 * asks for files the server no longer has, and only a reload brings the new ones.
 */
export const useUnloaded = create<{ shown: boolean }>()(() => ({ shown: false }));

export const showUnloaded = (): void => useUnloaded.setState({ shown: true });
export const dismissUnloaded = (): void => useUnloaded.setState({ shown: false });
