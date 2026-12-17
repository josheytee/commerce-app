// src/models/session.model.ts
import {
  Table,
  Column,
  Model,
  DataType,
  PrimaryKey,
  AutoIncrement,
  AllowNull,
  ForeignKey,
  BelongsTo,
} from 'sequelize-typescript';
import { UserModel } from './user.model';

@Table({
  timestamps: true,
  underscored: true,
  paranoid: true,
  tableName: 'sessions',
})
export class SessionModel extends Model<SessionModel> {
  @PrimaryKey
  @AutoIncrement
  @Column(DataType.INTEGER)
  id!: number;

  @AllowNull(false)
  @ForeignKey(() => UserModel)
  @Column(DataType.INTEGER)
  user_id!: number;

  @BelongsTo(() => UserModel)
  user: UserModel;

  /** Legacy plaintext token column; no longer written. */
  @AllowNull(true)
  @Column(DataType.STRING)
  token: string | null;

  /** SHA-256 of the access token. The token itself is never stored. */
  @Column({ type: DataType.STRING(64), unique: true })
  token_hash: string;

  /** Access token expiry. */
  @AllowNull(false)
  @Column(DataType.DATE)
  expires_at!: Date;

  /** SHA-256 of the current refresh token. */
  @Column({ type: DataType.STRING(64), unique: true })
  refresh_token_hash: string;

  /** The refresh token rotated away last; seeing it again means theft. */
  @Column({ type: DataType.STRING(64) })
  previous_refresh_token_hash: string | null;

  @Column(DataType.DATE)
  refresh_expires_at: Date;

  @Column(DataType.DATE)
  last_used_at: Date | null;

  @Column(DataType.DATE)
  revoked_at: Date | null;

  /** Vendor of the API client the user signed in through; null: platform or no key. */
  @Column(DataType.INTEGER)
  client_vendor_id: number | null;

  @Column(DataType.STRING(255))
  user_agent: string | null;

  @Column(DataType.STRING(64))
  ip: string | null;
}
