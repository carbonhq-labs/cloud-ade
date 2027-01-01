import { scopedSession } from "@/lib/scopedSession";

const session = scopedSession();
export const boardSession = session.get;
export const useBoardSession = session.use;
export const selectBoard = session.select;
