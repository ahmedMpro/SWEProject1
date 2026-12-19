// Timetable photo/PDF reading: POST /api/student/timetable/read. It only READS: the student reviews the result in the
// schedule page and confirms, and the normal PUT /api/student/schedule saves it. The file is processed in memory only.
import { Router } from 'express';
import { requireRole } from '../middleware/auth.js';
import { oneOf, base64Upload } from '../util.js';
import { aiEnabled, AiOffError } from '../services/llm.js';
import { readTimetable, TIMETABLE_FILE_TYPES, TIMETABLE_MAX_BYTES } from '../services/timetable.js';

export function timetableRoutes(db) {
  const r = Router();
  r.use(requireRole(db, 'student'));
  r.post('/read', async (req, res) => {
    const mediaType = oneOf(req.body?.media_type, 'File type', TIMETABLE_FILE_TYPES);
    const data = base64Upload(req.body?.data_base64, TIMETABLE_MAX_BYTES);
    if (!aiEnabled()) throw new AiOffError();
    res.json(await readTimetable({ mediaType, base64: data, userId: req.user.id }));
  });
  return r;
}
