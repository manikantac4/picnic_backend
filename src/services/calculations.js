const { db } = require('../db');

function roundMoney(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

function computeMemberSummary(members, settings) {
  const defaultFee = Number(settings?.perPersonFee ?? 500);
  let totalExpected = 0;
  let totalReceived = 0;
  let cashReceived = 0;
  let cardReceived = 0;
  let paidCount = 0;
  let unpaidCount = 0;
  let cashCount = 0;
  let cardCount = 0;

  for (const m of members) {
    const due = Number(m.amountDue ?? defaultFee);
    totalExpected += due;
    if (m.paid) {
      paidCount += 1;
      const paidAmt = Number(m.amountPaid > 0 ? m.amountPaid : due);
      totalReceived += paidAmt;
      if (m.paymentMethod === 'card') {
        cardReceived += paidAmt;
        cardCount += 1;
      } else {
        cashReceived += paidAmt;
        cashCount += 1;
      }
    } else {
      unpaidCount += 1;
    }
  }

  const pendingAmount = Math.max(0, roundMoney(totalExpected - totalReceived));
  const totalMembers = members.length;
  const collectionPercent = totalExpected > 0 ? Math.min(100, Math.round((totalReceived / totalExpected) * 100)) : 0;

  return {
    totalMembers,
    paidCount,
    unpaidCount,
    cashCount,
    cardCount,
    totalExpected: roundMoney(totalExpected),
    totalReceived: roundMoney(totalReceived),
    cashReceived: roundMoney(cashReceived),
    cardReceived: roundMoney(cardReceived),
    pendingAmount,
    collectionPercent,
  };
}

function computeExpenseSummary(expenses, memberSummary, settings) {
  const categories = ['food', 'transport', 'things'];
  const categoryBudgets = settings?.categoryBudgets || { food: 15000, transport: 9000, things: 6000 };

  const byCategory = {};
  for (const cat of categories) {
    byCategory[cat] = {
      category: cat,
      budgetCap: roundMoney(categoryBudgets[cat] ?? 0),
      plannedTotal: 0,
      spentTotal: 0,
      spentCash: 0,
      spentCard: 0,
      itemCount: 0,
      spentItemCount: 0,
      plannedItemCount: 0,
    };
  }

  let totalPlanned = 0;
  let totalSpent = 0;
  let spentByCash = 0;
  let spentByCard = 0;

  for (const item of expenses) {
    const cat = categories.includes(item.category) ? item.category : 'things';
    const planned = roundMoney(item.plannedAmount);
    const spent = roundMoney(item.spentAmount);
    const bucket = byCategory[cat];

    bucket.itemCount += 1;
    bucket.plannedTotal = roundMoney(bucket.plannedTotal + planned);
    totalPlanned = roundMoney(totalPlanned + planned);

    if (item.status === 'spent' || spent > 0) {
      bucket.spentItemCount += 1;
      bucket.spentTotal = roundMoney(bucket.spentTotal + spent);
      totalSpent = roundMoney(totalSpent + spent);
      if (item.paymentMethod === 'card') {
        bucket.spentCard = roundMoney(bucket.spentCard + spent);
        spentByCard = roundMoney(spentByCard + spent);
      } else {
        bucket.spentCash = roundMoney(bucket.spentCash + spent);
        spentByCash = roundMoney(spentByCash + spent);
      }
    } else {
      bucket.plannedItemCount += 1;
    }
  }

  for (const cat of categories) {
    const b = byCategory[cat];
    const effectiveBudget = b.budgetCap > 0 ? b.budgetCap : b.plannedTotal;
    b.remainingBudget = roundMoney(effectiveBudget - b.spentTotal);
    b.utilizationPercent = effectiveBudget > 0 ? Math.round((b.spentTotal / effectiveBudget) * 100) : 0;
  }

  const amountLeft = roundMoney(memberSummary.totalReceived - totalSpent);
  const cashLeft = roundMoney(memberSummary.cashReceived - spentByCash);
  const cardLeft = roundMoney(memberSummary.cardReceived - spentByCard);
  const projectedBalanceOnExpected = roundMoney(memberSummary.totalExpected - Math.max(totalPlanned, totalSpent));
  const totalCategoryBudget = roundMoney(
    byCategory.food.budgetCap + byCategory.transport.budgetCap + byCategory.things.budgetCap
  );

  return {
    totalPlanned,
    totalSpent,
    spentByCash,
    spentByCard,
    totalCategoryBudget,
    amountLeft,
    cashLeft,
    cardLeft,
    projectedBalanceOnExpected,
    byCategory,
  };
}

async function getFullFinancialSnapshot() {
  const [settings, members, expenses] = await Promise.all([
    db.settings.findOneAsync({ _id: 'picnic_config' }),
    db.members.findAsync({}).sort({ memberNumber: 1, createdAt: 1 }),
    db.expenses.findAsync({}).sort({ createdAt: -1 }),
  ]);

  const memberSummary = computeMemberSummary(members, settings);
  const expenseSummary = computeExpenseSummary(expenses, memberSummary, settings);

  return {
    settings,
    members,
    expenses,
    memberSummary,
    expenseSummary,
  };
}

module.exports = {
  roundMoney,
  computeMemberSummary,
  computeExpenseSummary,
  getFullFinancialSnapshot,
};
