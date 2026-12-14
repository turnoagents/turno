import { createHermesAdmission } from "../../src/agents/hermes-admission";

const url = process.env.TEST_DATABASE_URL;
const installation = process.env.TEST_INSTALLATION;
if (!url || !installation?.startsWith("test-"))
  throw new Error("A disposable test installation is required.");
const admission = createHermesAdmission(url, installation);
await admission.closeAdmission();
process.kill(process.pid, "SIGKILL");
