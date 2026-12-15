import { Router } from 'express';
import { db } from '../../db/knex';
import { authenticate, requireUser } from '../../middleware/authenticate';
import { formatInstant } from '../auto-repay/auto-repay.slots';

export const notificationRouter = Router();

const LIST_LIMIT = 50;

notificationRouter.get('/', authenticate, async (req, res) => {
  const user = requireUser(req);
  const rows = await db('notifications')
    .where({ user_id: user.id })
    .orderBy([
      { column: 'created_at', order: 'desc' },
      { column: 'id', order: 'desc' },
    ])
    .limit(LIST_LIMIT);

  res.json({
    data: rows.map((row) => ({
      id: Number(row.id),
      type: row.type,
      title: row.title,
      body: row.body,
      readAt: row.read_at ? formatInstant(new Date(row.read_at)) : null,
      createdAt: formatInstant(new Date(row.created_at)),
    })),
  });
});
