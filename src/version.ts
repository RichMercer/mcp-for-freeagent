import pkg from "../package.json";

export const VERSION: string = pkg.version;
export const REPO_URL = "https://github.com/RichMercer/mcp-for-freeagent";
export const USER_AGENT = `mcp-for-freeagent/${VERSION} (+${REPO_URL})`;
