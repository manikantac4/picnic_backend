const express = require('express');
const { db, recordAuditLog } = require('../db');
const { requireAuth, getClientIp } = require('../middleware/security');
const {
  createExpenseSchema,
  updateExpenseSchema,
  validateBody,
} = require('../utils/validation');
const { getFullFinancialSnapshot, roundMoney } = require('../services/calculations');

const router = express.Router();
router.use(requireAuth);

router.get('/', async (_req, res) => {
  try {
    const snapshot = await getFullFinancialSnapshot();
    res.json({
      expenses: snapshot.expenses,
      memberSummary: snapshot.memberSummary,
      expenseSummary: snapshot.expenseSummary,
      settings: snapshot.settings,
    });
  } catch (err) {
    console.error('GET /expenses error:', err);
    res.status(500).json({ error: 'Failed to load expenses' });
  }
});

router.post('/', validateBody(createExpenseSchema), async (req, res) => {
  try {
    const data = req.validatedBody;
    const now = new Date().toISOString();
    const spentAmount = roundMoney(data.spentAmount);
    const plannedAmount = roundMoney(data.plannedAmount);
    const status = data.status || (spentAmount > 0 ? 'spent' : 'planned');

    const created = await db.expenses.insertAsync({
      category: data.category,
      title: data.title,
      detail: data.detail || '',
      plannedAmount,
      spentAmount: status === 'spent' ? spentAmount : 0,
      paymentMethod: data.paymentMethod || 'cash',
      status,
      vendor: data.vendor || '',
      spentAt: status === 'spent' ? (data.spentAt || now) : null,
      createdAt: now,
      updatedAt: now,
    });

    await recordAuditLog({
      adminId: req.admin.id,
      adminUsername: req.admin.username,
      action: 'EXPENSE_CREATED',
      entityType: 'expense',
      entityId: created._id,
      summary: `Added [${created.category.toUpperCase()}] "${created.title}" (Planned: ${created.plannedAmount}, Spent: ${created.spentAmount})`,
      ip: getClientIp(req),
    });

    const snapshot = await getFullFinancialSnapshot();
    res.status(201).json({
      expense: created,
      memberSummary: snapshot.memberSummary,
      expenseSummary: snapshot.expenseSummary,
    });
  } catch (err) {
    console.error('POST /expenses error:', err);
    res.status(500).json({ error: 'Failed to create expense item' });
  }
});

router.patch('/:id', validateBody(updateExpenseSchema), async (req, res) => {
  try {
    const existing = await db.expenses.findOneAsync({ _id: req.params.id });
    if (!existing) return res.status(404).json({ error: 'Expense item not found' });

    const data = req.validatedBody;
    const now = new Date().toISOString();

    const nextPlanned = data.plannedAmount !== undefined ? roundMoney(data.plannedAmount) : existing.plannedAmount;
    let nextStatus = data.status !== undefined ? data.status : existing.status;
    let nextSpent = data.spentAmount !== undefined ? roundMoney(data.spentAmount) : existing.spentAmount;

    if (data.status === 'planned' && data.spentAmount === undefined) {
      nextSpent = 0;
    } else if (data.status === 'spent' && nextSpent === 0 && nextPlanned > 0 && data.spentAmount === undefined) {
      nextSpent = nextPlanned;
    } else if (data.spentAmount !== undefined && data.spentAmount > 0 && data.status === undefined) {
      nextStatus = 'spent';
    }

    const patch = {
      ...(data.category !== undefined ? { category: data.category } : {}),
      ...(data.title !== undefined ? { title: data.title } : {}),
      ...(data.detail !== undefined ? { detail: data.detail } : {}),
      ...(data.paymentMethod !== undefined ? { paymentMethod: data.paymentMethod } : {}),
      ...(data.vendor !== undefined ? { vendor: data.vendor } : {}),
      plannedAmount: nextPlanned,
      spentAmount: nextSpent,
      status: nextStatus,
      spentAt: nextStatus === 'spent' ? (data.spentAt !== undefined ? data.spentAt : existing.spentAt || now) : null,
      updatedAt: now,
    };

    await db.expenses.updateAsync({ _id: existing._id }, { $set: patch });
    const updated = await db.expenses.findOneAsync({ _id: existing._id });

    await recordAuditLog({
      adminId: req.admin.id,
      adminUsername: req.admin.username,
      action: 'EXPENSE_UPDATED',
      entityType: 'expense',
      entityId: existing._id,
      summary: `Updated [${updated.category.toUpperCase()}] "${updated.title}" (Spent: ${updated.spentAmount})`,
      ip: getClientIp(req),
    });

    const snapshot = await getFullFinancialSnapshot();
    res.json({
      expense: updated,
      memberSummary: snapshot.memberSummary,
      expenseSummary: snapshot.expenseSummary,
    });
  } catch (err) {
    console.error('PATCH /expenses/:id error:', err);
    res.status(500).json({ error: 'Failed to update expense item' });
  }
});

router.delete('/:id', async (req, res) => {
  try {
    const existing = await db.expenses.findOneAsync({ _id: req.params.id });
    if (!existing) return res.status(404).json({ error: 'Expense item not found' });

    await db.expenses.removeAsync({ _id: existing._id }, {});

    await recordAuditLog({
      adminId: req.admin.id,
      adminUsername: req.admin.username,
      action: 'EXPENSE_DELETED',
      entityType: 'expense',
      entityId: existing._id,
      summary: `Deleted [${existing.category.toUpperCase()}] "${existing.title}"`,
      ip: getClientIp(req),
    });

    const snapshot = await getFullFinancialSnapshot();
    res.json({
      ok: true,
      memberSummary: snapshot.memberSummary,
      expenseSummary: snapshot.expenseSummary,
    });
  } catch (err) {
    console.error('DELETE /expenses/:id error:', err);
    res.status(500).json({ error: 'Failed to delete expense item' });
  }
});

module.exports = router;
