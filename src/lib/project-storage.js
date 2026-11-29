import { working } from './workspace.js';

export const kvGet = async (key) => working.read(key);
export const kvSet = async (key, value) => working.write(key, value);
export const kvSetConfirmed = kvSet;
export const kvDel = async (key) => working.remove(key);
export const kvList = async (prefix) => working.list(prefix);
