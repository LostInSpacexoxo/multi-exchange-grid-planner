#!/usr/bin/env node
import { message, run } from "./command.js";
try {
  console.log(await run(process.argv.slice(2)));
} catch (error) {
  console.error(message(error));
  process.exitCode = 1;
}
