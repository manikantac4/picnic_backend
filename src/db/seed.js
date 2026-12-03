const { db } = require('./index');
const { hashPassword } = require('../utils/crypto');
const { STUDENTS } = require('./students');

async function seedDatabase() {
  const existingSettings = await db.settings.findOneAsync({ _id: 'picnic_config' });
  if (!existingSettings) {
    await db.settings.insertAsync({
      _id: 'picnic_config',
      eventName: 'Grand Picnic Party',
      eventDate: '2026-12-20',
      location: 'Green Valley Resort & Park',
      perPersonFee: 500,
      currencySymbol: '₹',
      targetMembers: 60,
      categoryBudgets: {
        food: 15000,
        transport: 9000,
        things: 6000,
      },
      updatedAt: new Date().toISOString(),
    });
  }

  const adminCount = await db.admins.countAsync({});
  if (adminCount === 0) {
    const defaultPasswordHash = await hashPassword('Picnic@2026!');
    await db.admins.insertAsync({
      username: 'admin',
      displayName: 'Lead Organizer',
      role: 'superadmin',
      passwordHash: defaultPasswordHash,
      isDefaultPassword: true,
      failedAttempts: 0,
      lockedUntil: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }

  const memberCount = await db.members.countAsync({});
  if (memberCount === 0) {
    const now = new Date().toISOString();
    const initialMembers = STUDENTS.map((student) => ({
      memberNumber: student.memberNumber,
      rollNumber: student.rollNumber,
      name: student.name,
      phone: '',
      group: student.rollNumber.startsWith('LE') ? 'Lateral Entry' : 'Regular',
      amountDue: 500,
      paid: false,
      paymentMethod: null,
      amountPaid: 0,
      paidAt: null,
      notes: '',
      createdAt: now,
      updatedAt: now,
    }));
    await db.members.insertAsync(initialMembers);
  }

  const expenseCount = await db.expenses.countAsync({});
  if (expenseCount === 0) {
    const now = new Date().toISOString();
    const plannedSeed = [
      {
        category: 'food',
        title: 'Breakfast & Welcome Snacks',
        detail: 'Tea, coffee, sandwiches & fruit platters for 60 members',
        plannedAmount: 4500,
        spentAmount: 0,
        paymentMethod: 'cash',
        status: 'planned',
        vendor: '',
        spentAt: null,
        createdAt: now,
        updatedAt: now,
      },
      {
        category: 'food',
        title: 'Main Lunch Buffet & Cold Drinks',
        detail: 'Full lunch combo, biryani/meals, water bottles & juice',
        plannedAmount: 10500,
        spentAmount: 0,
        paymentMethod: 'card',
        status: 'planned',
        vendor: '',
        spentAt: null,
        createdAt: now,
        updatedAt: now,
      },
      {
        category: 'transport',
        title: 'AC Charter Bus Rental (60 Seater)',
        detail: 'Round-trip bus hire including driver allowance',
        plannedAmount: 7500,
        spentAmount: 0,
        paymentMethod: 'card',
        status: 'planned',
        vendor: '',
        spentAt: null,
        createdAt: now,
        updatedAt: now,
      },
      {
        category: 'transport',
        title: 'Toll, Parking & Fuel Contingency',
        detail: 'Highway tolls and resort parking fees',
        plannedAmount: 1500,
        spentAmount: 0,
        paymentMethod: 'cash',
        status: 'planned',
        vendor: '',
        spentAt: null,
        createdAt: now,
        updatedAt: now,
      },
      {
        category: 'things',
        title: 'Games, Speaker & Sports Gear',
        detail: 'Bluetooth speaker, cricket/volleyball set, prizes',
        plannedAmount: 3500,
        spentAmount: 0,
        paymentMethod: 'card',
        status: 'planned',
        vendor: '',
        spentAt: null,
        createdAt: now,
        updatedAt: now,
      },
      {
        category: 'things',
        title: 'Disposables, Mats & First Aid Kit',
        detail: 'Eco plates, cups, tissues, picnic mats, medical kit',
        plannedAmount: 2500,
        spentAmount: 0,
        paymentMethod: 'cash',
        status: 'planned',
        vendor: '',
        spentAt: null,
        createdAt: now,
        updatedAt: now,
      },
    ];
    await db.expenses.insertAsync(plannedSeed);
  }
}

module.exports = { seedDatabase };
