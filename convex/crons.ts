import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();
crons.interval("retry stale notifications", { minutes: 10 }, internal.automation.sweep);
export default crons;
