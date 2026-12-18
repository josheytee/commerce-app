import {
  AllowNull,
  AutoIncrement,
  Column,
  CreatedAt,
  DataType,
  ForeignKey,
  Model,
  PrimaryKey,
  Table,
} from 'sequelize-typescript';
import { UserModel } from './user.model';

/**
 * A password-reset link. `token` holds the SHA-256 of the secret sent by
 * email, never the secret. Rows are deleted when used, so each link works
 * once.
 */
@Table({
  timestamps: true,
  underscored: true,
  tableName: 'password_resets',
  indexes: [
    { unique: true, fields: ['token'], name: 'password_resets_token_uq' },
    { fields: ['user_id'], name: 'password_resets_user_idx' },
  ],
})
export class PasswordResetModel extends Model<PasswordResetModel> {
  @PrimaryKey
  @AutoIncrement
  @Column(DataType.INTEGER)
  id!: number;

  @AllowNull(false)
  @ForeignKey(() => UserModel)
  @Column(DataType.INTEGER)
  user_id!: number;

  @AllowNull(false)
  @Column(DataType.STRING(64))
  token!: string;

  @AllowNull(false)
  @Column(DataType.DATE)
  expires_at!: Date;

  @AllowNull(true)
  @Column(DataType.STRING(45))
  requested_ip!: string | null;

  @CreatedAt
  created_at!: Date;
}
