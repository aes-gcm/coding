// Stdio MCP fixture that fails at startup the way misconfigured servers do: a message on stderr, then exit 1.
process.stderr.write('boom: MISSING_API_KEY is not set\n', () => process.exit(1));
