// How a bus's GPS device buffers and uploads fixes to POST /api/ingest/batch. One definition for every sender: the driver
// app on a phone (pages/driver/useGpsSender.js) and the Campus Simulator (simulator/), so both put the same load on the server.
export const GPS_TUNING = {
  minGapMs: 3000, // at most one fix per 3 s is kept
  flushMs: 10000, // try to send every 10 s...
  flushAt: 20, // ...or as soon as this many are waiting
  batchMax: 200, // the server's limit per request
  maxBuffer: 600, // ~30 min of driving; beyond this the OLDEST are dropped and counted
  silentAfterMs: 20000, // no fix for this long = "no GPS signal"
};
