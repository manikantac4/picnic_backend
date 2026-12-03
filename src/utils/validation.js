const { z } = require('zod');

const passwordStrengthSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password too long')
  .regex(/[A-Z]/, 'Password must include an uppercase letter')
  .regex(/[a-z]/, 'Password must include a lowercase letter')
  .regex(/[0-9]/, 'Password must include a number')
  .regex(/[^A-Za-z0-9]/, 'Password must include a special character');

const loginSchema = z.object({
  username: z.string().trim().min(2).max(50),
  password: z.string().min(1).max(128),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: passwordStrengthSchema,
});

const createAdminSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3)
    .max(40)
    .regex(/^[a-zA-Z0-9._-]+$/, 'Username can only contain letters, numbers, dot, underscore, or hyphen'),
  displayName: z.string().trim().min(2).max(80),
  password: passwordStrengthSchema,
  role: z.enum(['admin', 'superadmin']).default('admin'),
});

const createMemberSchema = z.object({
  rollNumber: z.string().trim().max(30).optional().default(''),
  name: z.string().trim().min(1, 'Name is required').max(120),
  phone: z.string().trim().max(30).optional().default(''),
  group: z.string().trim().max(40).optional().default('Regular'),
  amountDue: z.coerce.number().min(0).max(1000000).optional(),
  paid: z.boolean().optional().default(false),
  paymentMethod: z.enum(['cash', 'card']).nullable().optional().default(null),
  amountPaid: z.coerce.number().min(0).max(1000000).optional(),
  notes: z.string().trim().max(300).optional().default(''),
});

const updateMemberSchema = z
  .object({
    rollNumber: z.string().trim().max(30).optional(),
    name: z.string().trim().min(1).max(120).optional(),
    phone: z.string().trim().max(30).optional(),
    group: z.string().trim().max(40).optional(),
    amountDue: z.coerce.number().min(0).max(1000000).optional(),
    paid: z.boolean().optional(),
    paymentMethod: z.enum(['cash', 'card']).nullable().optional(),
    amountPaid: z.coerce.number().min(0).max(1000000).optional(),
    paidAt: z.string().nullable().optional(),
    notes: z.string().trim().max(300).optional(),
  })
  .strict();

const bulkMembersSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(500),
  paid: z.boolean().optional(),
  paymentMethod: z.enum(['cash', 'card']).nullable().optional(),
  amountDue: z.coerce.number().min(0).max(1000000).optional(),
});

const createExpenseSchema = z.object({
  category: z.enum(['food', 'transport', 'things']),
  title: z.string().trim().min(1, 'Title is required').max(120),
  detail: z.string().trim().max(500).optional().default(''),
  plannedAmount: z.coerce.number().min(0).max(10000000).optional().default(0),
  spentAmount: z.coerce.number().min(0).max(10000000).optional().default(0),
  paymentMethod: z.enum(['cash', 'card']).optional().default('cash'),
  status: z.enum(['planned', 'spent']).optional(),
  vendor: z.string().trim().max(120).optional().default(''),
  spentAt: z.string().nullable().optional(),
});

const updateExpenseSchema = z
  .object({
    category: z.enum(['food', 'transport', 'things']).optional(),
    title: z.string().trim().min(1).max(120).optional(),
    detail: z.string().trim().max(500).optional(),
    plannedAmount: z.coerce.number().min(0).max(10000000).optional(),
    spentAmount: z.coerce.number().min(0).max(10000000).optional(),
    paymentMethod: z.enum(['cash', 'card']).optional(),
    status: z.enum(['planned', 'spent']).optional(),
    vendor: z.string().trim().max(120).optional(),
    spentAt: z.string().nullable().optional(),
  })
  .strict();

const updateSettingsSchema = z
  .object({
    eventName: z.string().trim().min(1).max(120).optional(),
    eventDate: z.string().trim().max(40).optional(),
    location: z.string().trim().max(150).optional(),
    perPersonFee: z.coerce.number().min(0).max(1000000).optional(),
    currencySymbol: z.string().trim().min(1).max(6).optional(),
    targetMembers: z.coerce.number().int().min(1).max(5000).optional(),
    syncUnpaidMemberFees: z.boolean().optional(),
    categoryBudgets: z
      .object({
        food: z.coerce.number().min(0).max(10000000),
        transport: z.coerce.number().min(0).max(10000000),
        things: z.coerce.number().min(0).max(10000000),
      })
      .optional(),
  })
  .strict();

function validateBody(schema) {
  return (req, res, next) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0];
      return res.status(400).json({
        error: firstIssue ? `${firstIssue.path.join('.') || 'input'}: ${firstIssue.message}` : 'Validation failed',
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    req.validatedBody = parsed.data;
    next();
  };
}

module.exports = {
  loginSchema,
  changePasswordSchema,
  createAdminSchema,
  createMemberSchema,
  updateMemberSchema,
  bulkMembersSchema,
  createExpenseSchema,
  updateExpenseSchema,
  updateSettingsSchema,
  validateBody,
};
