// Where the harness writes evidence. Tests (node --test sets NODE_TEST_CONTEXT) write to a throwaway temp folder,
// never into the real logs/ and data/ (on 16 Dec, test runs mixed fake failures into a live run's logs).
import { tmpdir } from "node:os";
import { join } from "node:path";

const testRoot = () => join(tmpdir(), `harness-test-${process.pid}`);
export const logDir = () => process.env.LOG_DIR ?? (process.env.NODE_TEST_CONTEXT ? join(testRoot(), "logs") : "logs");
export const dataDir = () => process.env.DATA_DIR ?? (process.env.NODE_TEST_CONTEXT ? join(testRoot(), "data") : "data");
