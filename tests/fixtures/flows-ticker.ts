/**
 * A stand-in for everything else living in the pi process while a check runs: a timer that
 * appends one line to FLOWS_TICK_LOG every 50 ms. In an Archon Run the same process hosts
 * every node's pi session and the stream Archon's idle watchdog listens to, so a check that
 * stops this timer stops all of them. The timer is unref'd so it never keeps pi alive.
 */
import { appendFileSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function ticker(_pi: ExtensionAPI): void {
	const log = process.env.FLOWS_TICK_LOG;

	if (!log) {return;}

	setInterval(() => appendFileSync(log, "tick\n"), 50).unref();
}
