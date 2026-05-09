#!/usr/bin/env node

import { createOptions, run, UserFacingError } from "./injector.js";

try {
  await run(createOptions(process.argv.slice(2)));
} catch (error) {
  if (error instanceof UserFacingError) {
    console.error(`Error: ${error.message}`);
  } else {
    console.error(error);
  }
  process.exitCode = 1;
}
