"""user licenses + seat pricing

Revision ID: b3f7c1d9e204
Revises: ca55a0096e62
Create Date: 2026-12-04 00:00:00.000000

按用户数收费（定价口径 2026-12-04）：

- 新表 ``user_licenses`` —— **许可跟人走**（Office 365 式）：租户买 N 份，
  管理员把许可指定给具体的人；换人时先回收再指定。
  （与 ``tenant_module_licenses`` 正交：那张表是"租户 × 模块 买没买"，
  这张表是"租户 × 用户 有没有付费席位"。）
- ``saas_plans`` 补 ``price_per_seat`` / ``min_seats`` / ``trial_days`` /
  ``plan_kind`` —— 每席位单价、起订席位、试用天数、计划种类。
- ``tenant_subscriptions`` 补 ``seats``（已购许可份额）/ ``trial_end``
  （90 天试用截止）/ ``renewal_price_amount``（续费价快照 —— 改套餐价
  不影响已签合同，"续费按签约价"）。

新增列全部可空或带默认值，老库上直接 ADD COLUMN 即可，不动任何既有列的类型。
"""
from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = 'b3f7c1d9e204'
down_revision = 'ca55a0096e62'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'user_licenses',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('tenant_id', sa.Uuid(), nullable=False),
        sa.Column('user_id', sa.Uuid(), nullable=False),
        sa.Column('license_code', sa.Text(), nullable=False, server_default='standard'),
        sa.Column('source', sa.Text(), nullable=False, server_default='plan'),
        sa.Column('status', sa.Text(), nullable=False, server_default='active'),
        sa.Column('starts_on', sa.Date(), nullable=True),
        sa.Column('ends_on', sa.Date(), nullable=True),
        sa.Column('assigned_at', sa.DateTime(timezone=True), server_default=sa.text('(CURRENT_TIMESTAMP)'), nullable=False),
        sa.Column('assigned_by', sa.Uuid(), nullable=True),
        sa.Column('note', sa.Text(), nullable=True),
        sa.ForeignKeyConstraint(['assigned_by'], ['users.id']),
        sa.ForeignKeyConstraint(['tenant_id'], ['tenants.id']),
        sa.ForeignKeyConstraint(['user_id'], ['users.id']),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('tenant_id', 'user_id', name='uq_user_licenses_tenant_user'),
    )

    op.add_column('saas_plans', sa.Column('price_per_seat', sa.Numeric(precision=18, scale=2), nullable=True))
    op.add_column('saas_plans', sa.Column('min_seats', sa.Integer(), nullable=True))
    op.add_column('saas_plans', sa.Column('trial_days', sa.Integer(), nullable=True))
    op.add_column('saas_plans', sa.Column('plan_kind', sa.Text(), nullable=True, server_default='standard'))

    op.add_column('tenant_subscriptions', sa.Column('seats', sa.Integer(), nullable=True))
    op.add_column('tenant_subscriptions', sa.Column('trial_end', sa.Date(), nullable=True))
    op.add_column('tenant_subscriptions', sa.Column('renewal_price_amount', sa.Numeric(precision=18, scale=2), nullable=True))

    # 服务申请单（试用 / 开通 / 报价 / 私有化）—— 公开入口收单，平台侧审批
    op.create_table(
        'service_requests',
        sa.Column('id', sa.Uuid(), nullable=False),
        sa.Column('kind', sa.Text(), nullable=False, server_default='trial'),
        sa.Column('company', sa.Text(), nullable=True),
        sa.Column('contact_name', sa.Text(), nullable=True),
        sa.Column('email', sa.Text(), nullable=False),
        sa.Column('phone', sa.Text(), nullable=True),
        sa.Column('country', sa.Text(), nullable=True),
        sa.Column('seats', sa.Integer(), nullable=True),
        sa.Column('plan_code', sa.Text(), nullable=True),
        sa.Column('needs_private', sa.Boolean(), nullable=False, server_default='0'),
        sa.Column('needs_integration', sa.Boolean(), nullable=False, server_default='0'),
        sa.Column('needs_migration', sa.Boolean(), nullable=False, server_default='0'),
        sa.Column('message', sa.Text(), nullable=True),
        sa.Column('status', sa.Text(), nullable=False, server_default='new'),
        sa.Column('handled_by', sa.Uuid(), nullable=True),
        sa.Column('handled_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('(CURRENT_TIMESTAMP)'), nullable=False),
        sa.PrimaryKeyConstraint('id'),
    )


def downgrade() -> None:
    op.drop_table('service_requests')
    op.drop_column('tenant_subscriptions', 'renewal_price_amount')
    op.drop_column('tenant_subscriptions', 'trial_end')
    op.drop_column('tenant_subscriptions', 'seats')
    op.drop_column('saas_plans', 'plan_kind')
    op.drop_column('saas_plans', 'trial_days')
    op.drop_column('saas_plans', 'min_seats')
    op.drop_column('saas_plans', 'price_per_seat')
    op.drop_table('user_licenses')
