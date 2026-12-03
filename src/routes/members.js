const express = require('express');
const { db, recordAuditLog } = require('../db');
const { STUDENTS } = require('../db/students');
const { requireAuth, getClientIp } = require('../middleware/security');
const {
  createMemberSchema,
  updateMemberSchema,
  bulkMembersSchema,
  validateBody,
} = require('../utils/validation');
const { getFullFinancialSnapshot, roundMoney } = require('../services/calculations');

const router = express.Router();
router.use(requireAuth);

router.get('/', async (_req, res) => {
  try {
    const snapshot = await getFullFinancialSnapshot();
    res.json({
      members: snapshot.members,
      studentsCatalog: STUDENTS,
      memberSummary: snapshot.memberSummary,
      expenseSummary: snapshot.expenseSummary,
      settings: snapshot.settings,
    });
  } catch (err) {
    console.error('GET /members error:', err);
    res.status(500).json({ error: 'Failed to load members' });
  }
});

router.post('/', validateBody(createMemberSchema), async (req, res) => {
  try {
    const data = req.validatedBody;
    const settings = await db.settings.findOneAsync({ _id: 'picnic_config' });
    const defaultFee = Number(settings?.perPersonFee ?? 500);

    const existing = await db.members.findAsync({}).sort({ memberNumber: -1 }).limit(1);
    const nextNumber = existing.length > 0 ? (existing[0].memberNumber || 0) + 1 : 1;

    const amountDue = roundMoney(data.amountDue ?? defaultFee);
    const paid = Boolean(data.paid);
    const paymentMethod = paid ? (data.paymentMethod || 'cash') : null;
    const amountPaid = paid ? roundMoney(data.amountPaid ?? amountDue) : 0;
    const now = new Date().toISOString();

    const created = await db.members.insertAsync({
      memberNumber: nextNumber,
      rollNumber: data.rollNumber || '',
      name: data.name,
      phone: data.phone || '',
      group: data.group || 'Regular',
      amountDue,
      paid,
      paymentMethod,
      amountPaid,
      paidAt: paid ? now : null,
      notes: data.notes || '',
      createdAt: now,
      updatedAt: now,
    });

    await recordAuditLog({
      adminId: req.admin.id,
      adminUsername: req.admin.username,
      action: 'MEMBER_CREATED',
      entityType: 'member',
      entityId: created._id,
      summary: `Added member "${created.name}" (${paid ? `Paid via ${paymentMethod}` : 'Unpaid'})`,
      ip: getClientIp(req),
    });

    const snapshot = await getFullFinancialSnapshot();
    res.status(201).json({
      member: created,
      memberSummary: snapshot.memberSummary,
      expenseSummary: snapshot.expenseSummary,
    });
  } catch (err) {
    console.error('POST /members error:', err);
    res.status(500).json({ error: 'Failed to create member' });
  }
});

router.post('/bulk', validateBody(bulkMembersSchema), async (req, res) => {
  try {
    const { ids, paid, paymentMethod, amountDue } = req.validatedBody;
    const members = await db.members.findAsync({ _id: { $in: ids } });
    const now = new Date().toISOString();

    let updatedCount = 0;
    for (const m of members) {
      const nextDue = amountDue !== undefined ? roundMoney(amountDue) : Number(m.amountDue ?? 500);
      const nextPaid = paid !== undefined ? paid : m.paid;
      const nextMethod = nextPaid ? (paymentMethod || m.paymentMethod || 'cash') : null;
      const nextAmountPaid = nextPaid ? (m.amountPaid > 0 && amountDue === undefined ? m.amountPaid : nextDue) : 0;

      await db.members.updateAsync(
        { _id: m._id },
        {
          $set: {
            amountDue: nextDue,
            paid: nextPaid,
            paymentMethod: nextMethod,
            amountPaid: nextAmountPaid,
            paidAt: nextPaid ? (m.paidAt || now) : null,
            updatedAt: now,
          },
        }
      );
      updatedCount += 1;
    }

    await recordAuditLog({
      adminId: req.admin.id,
      adminUsername: req.admin.username,
      action: 'MEMBERS_BULK_UPDATED',
      entityType: 'member',
      summary: `Bulk updated ${updatedCount} member(s)`,
      ip: getClientIp(req),
    });

    const snapshot = await getFullFinancialSnapshot();
    res.json({
      updatedCount,
      members: snapshot.members,
      memberSummary: snapshot.memberSummary,
      expenseSummary: snapshot.expenseSummary,
    });
  } catch (err) {
    console.error('POST /members/bulk error:', err);
    res.status(500).json({ error: 'Bulk update failed' });
  }
});

router.patch('/:id', validateBody(updateMemberSchema), async (req, res) => {
  try {
    const existing = await db.members.findOneAsync({ _id: req.params.id });
    if (!existing) return res.status(404).json({ error: 'Member not found' });

    const data = req.validatedBody;
    const now = new Date().toISOString();

    const nextDue = data.amountDue !== undefined ? roundMoney(data.amountDue) : existing.amountDue;
    const nextPaid = data.paid !== undefined ? data.paid : existing.paid;

    let nextMethod = data.paymentMethod !== undefined ? data.paymentMethod : existing.paymentMethod;
    if (nextPaid && !nextMethod) {
      nextMethod = 'cash';
    }
    if (!nextPaid) {
      nextMethod = null;
    }

    let nextAmountPaid = existing.amountPaid;
    if (!nextPaid) {
      nextAmountPaid = 0;
    } else if (data.amountPaid !== undefined) {
      nextAmountPaid = roundMoney(data.amountPaid);
    } else if (!existing.paid && nextPaid) {
      nextAmountPaid = nextDue;
    } else if (data.amountDue !== undefined && existing.amountPaid === existing.amountDue) {
      nextAmountPaid = nextDue;
    }

    const nextPaidAt = nextPaid
      ? (data.paidAt !== undefined ? data.paidAt : existing.paidAt || now)
      : null;

    const patch = {
      ...(data.rollNumber !== undefined ? { rollNumber: data.rollNumber } : {}),
      ...(data.name !== undefined ? { name: data.name } : {}),
      ...(data.phone !== undefined ? { phone: data.phone } : {}),
      ...(data.group !== undefined ? { group: data.group } : {}),
      ...(data.notes !== undefined ? { notes: data.notes } : {}),
      amountDue: nextDue,
      paid: nextPaid,
      paymentMethod: nextMethod,
      amountPaid: nextAmountPaid,
      paidAt: nextPaidAt,
      updatedAt: now,
    };

    await db.members.updateAsync({ _id: existing._id }, { $set: patch });
    const updated = await db.members.findOneAsync({ _id: existing._id });

    await recordAuditLog({
      adminId: req.admin.id,
      adminUsername: req.admin.username,
      action: 'MEMBER_UPDATED',
      entityType: 'member',
      entityId: existing._id,
      summary: `Updated "${updated.name}" (${updated.paid ? `Paid ${updated.amountPaid} via ${updated.paymentMethod}` : 'Unpaid'})`,
      ip: getClientIp(req),
    });

    const snapshot = await getFullFinancialSnapshot();
    res.json({
      member: updated,
      memberSummary: snapshot.memberSummary,
      expenseSummary: snapshot.expenseSummary,
    });
  } catch (err) {
    console.error('PATCH /members/:id error:', err);
    res.status(500).json({ error: 'Failed to update member' });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const existing = await db.members.findOneAsync({ _id: req.params.id });
    if (!existing) return res.status(404).json({ error: 'Member not found' });

    await db.members.removeAsync({ _id: existing._id }, {});

    await recordAuditLog({
      adminId: req.admin.id,
      adminUsername: req.admin.username,
      action: 'MEMBER_DELETED',
      entityType: 'member',
      entityId: existing._id,
      summary: `Removed member "${existing.name}"`,
      ip: getClientIp(req),
    });

    const snapshot = await getFullFinancialSnapshot();
    res.json({
      ok: true,
      memberSummary: snapshot.memberSummary,
      expenseSummary: snapshot.expenseSummary,
    });
  } catch (err) {
    console.error('DELETE /members/:id error:', err);
    res.status(500).json({ error: 'Failed to delete member' });
  }
});

module.exports = router;
