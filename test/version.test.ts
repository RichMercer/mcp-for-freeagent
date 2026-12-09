import { USER_AGENT, VERSION } from "../src/version";
import pkg from "../package.json";

it("builds the user agent from the package version", () => {
  expect(VERSION).toBe(pkg.version);
  expect(USER_AGENT).toMatch(
    /^mcp-for-freeagent\/\d+\.\d+\.\d+ \(\+https:\/\/github\.com\/RichMercer\/mcp-for-freeagent\)$/,
  );
});
