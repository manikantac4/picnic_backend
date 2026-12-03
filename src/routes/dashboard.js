const express = require('express');
const { db, recordAuditLog } = require('../db');
const { requireAuth, requireSuperadmin, getClientIp } = require('../middleware/security');
const { updateSettingsSchema, validateBody } = require('../utils/validation');
const { getFullFinancialSnapshot, roundMoney } = require('../services/calculations');

const router = express.Router();
router.use(requireAuth);

function escapeCsvCell(value) {
  const str = String(value ?? '');
  // Neutralize CSV formula injection (=, +, -, @, tab, CR)
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return `"${safe.replace(/"/g, '""')}"`;
}

router.get('/summary', async (req, res) => {
  try {
    const snapshot = await getFullFinancialSnapshot();
    const recentLogs =
      req.admin.role === 'superadmin'
        ? await db.auditLogs.findAsync({}).sort({ createdAt: -1 }).limit(12)
        : [];
    res.json({
      settings: snapshot.settings,
      memberSummary: snapshot.memberSummary,
      expenseSummary: snapshot.expenseSummary,
      recentLogs,
    });
  } catch (err) {
    console.error('GET /dashboard/summary error:', err);
    res.status(500).json({ error: 'Failed to compute summary' });
  }
});

router.get('/settings', async (_req, res) => {
  const settings = await db.settings.findOneAsync({ _id: 'picnic_config' });
  res.json({ settings });
});

router.patch('/settings', requireSuperadmin, validateBody(updateSettingsSchema), async (req, res) => {
  try {
    const data = req.validatedBody;
    const existing = await db.settings.findOneAsync({ _id: 'picnic_config' });
    const now = new Date().toISOString();

    const patch = {
      ...(data.eventName !== undefined ? { eventName: data.eventName } : {}),
      ...(data.eventDate !== undefined ? { eventDate: data.eventDate } : {}),
      ...(data.location !== undefined ? { location: data.location } : {}),
      ...(data.perPersonFee !== undefined ? { perPersonFee: roundMoney(data.perPersonFee) } : {}),
      ...(data.currencySymbol !== undefined ? { currencySymbol: data.currencySymbol } : {}),
      ...(data.targetMembers !== undefined ? { targetMembers: data.targetMembers } : {}),
      ...(data.categoryBudgets !== undefined
        ? {
            categoryBudgets: {
              food: roundMoney(data.categoryBudgets.food),
              transport: roundMoney(data.categoryBudgets.transport),
              things: roundMoney(data.categoryBudgets.things),
            },
          }
        : {}),
      updatedAt: now,
    };

    await db.settings.updateAsync({ _id: 'picnic_config' }, { $set: patch });

    if (data.syncUnpaidMemberFees && data.perPersonFee !== undefined) {
      await db.members.updateAsync(
        { paid: false },
        { $set: { amountDue: roundMoney(data.perPersonFee), updatedAt: now } },
        { multi: true }
      );
    }

    await recordAuditLog({
      adminId: req.admin.id,
      adminUsername: req.admin.username,
      action: 'SETTINGS_UPDATED',
      entityType: 'settings',
      entityId: 'picnic_config',
      summary: `Updated picnic settings${data.syncUnpaidMemberFees ? ' & synced unpaid fees' : ''}`,
      ip: getClientIp(req),
    });

    const snapshot = await getFullFinancialSnapshot();
    res.json({
      settings: snapshot.settings,
      memberSummary: snapshot.memberSummary,
      expenseSummary: snapshot.expenseSummary,
    });
  } catch (err) {
    console.error('PATCH /dashboard/settings error:', err);
    res.status(500).json({ error: 'Failed to update settings' });
  }
});

router.get('/export/csv', async (_req, res) => {
  try {
    const snapshot = await getFullFinancialSnapshot();
    const lines = [];

    lines.push('SECTION,FIELD,VALUE');
    lines.push(['SUMMARY', 'Event Name', snapshot.settings?.eventName].map(escapeCsvCell).join(','));
    lines.push(['SUMMARY', 'Total Members', snapshot.memberSummary.totalMembers].map(escapeCsvCell).join(','));
    lines.push(['SUMMARY', 'Paid Members', snapshot.memberSummary.paidCount].map(escapeCsvCell).join(','));
    lines.push(['SUMMARY', 'Unpaid Members', snapshot.memberSummary.unpaidCount].map(escapeCsvCell).join(','));
    lines.push(['SUMMARY', 'Total Received', snapshot.memberSummary.totalReceived].map(escapeCsvCell).join(','));
    lines.push(['SUMMARY', 'Cash Received', snapshot.memberSummary.cashReceived].map(escapeCsvCell).join(','));
    lines.push(['SUMMARY', 'Card Received', snapshot.memberSummary.cardReceived].map(escapeCsvCell).join(','));
    lines.push(['SUMMARY', 'Pending Collection', snapshot.memberSummary.pendingAmount].map(escapeCsvCell).join(','));
    lines.push(['SUMMARY', 'Total Spent', snapshot.expenseSummary.totalSpent].map(escapeCsvCell).join(','));
    lines.push(['SUMMARY', 'Amount Left With Me', snapshot.expenseSummary.amountLeft].map(escapeCsvCell).join(','));
    lines.push('');

    lines.push('MEMBERS');
    lines.push(['#', 'Roll Number', 'Name', 'Group', 'Phone', 'Amount Due', 'Status', 'Method', 'Amount Paid', 'Paid At', 'Notes'].map(escapeCsvCell).join(','));
    for (const m of snapshot.members) {
      lines.push(
        [
          m.memberNumber,
          m.rollNumber || '-',
          m.name,
          m.group,
          m.phone,
          m.amountDue,
          m.paid ? 'Paid' : 'Not Paid',
          m.paymentMethod || '-',
          m.amountPaid,
          m.paidAt || '-',
          m.notes,
        ]
          .map(escapeCsvCell)
          .join(',')
      );
    }
    lines.push('');

    lines.push('PLANNING & EXPENSES');
    lines.push(['Category', 'Title', 'Detail', 'Status', 'Planned Cost', 'Actual Spent', 'Method', 'Vendor', 'Spent At'].map(escapeCsvCell).join(','));
    for (const e of snapshot.expenses) {
      lines.push(
        [
          e.category.toUpperCase(),
          e.title,
          e.detail,
          e.status,
          e.plannedAmount,
          e.spentAmount,
          e.paymentMethod,
          e.vendor,
          e.spentAt || '-',
        ]
          .map(escapeCsvCell)
          .join(',')
      );
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="picnic-report.csv"');
    res.send(lines.join('\r\n'));
  } catch (err) {
    console.error('Export CSV error:', err);
    res.status(500).json({ error: 'Failed to export report' });
  }
});

module.exports = router;
