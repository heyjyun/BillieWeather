import base from "/Users/helloworld/Documents/Develop/BillieWeather/clients/universal/vite.config.ts";
const b: any = base;
export default { ...b, test: { ...b.test, include: ["/private/tmp/claude-502/s/611616858746/scratchpad/v3/*.test.ts"], maxWorkers: 1, testTimeout: 60000 } };
