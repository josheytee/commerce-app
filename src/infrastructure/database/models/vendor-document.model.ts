import {
  BelongsTo,
  CreatedAt,
  Column,
  DataType,
  DeletedAt,
  ForeignKey,
  Model,
  Table,
  UpdatedAt,
} from 'sequelize-typescript';
import { VendorModel } from './vendor.model';

/** Kinds of document a business can send for verification. */
export const VENDOR_DOCUMENT_TYPES = [
  'cac_certificate',
  'business_name_registration',
  'national_id',
  'drivers_license',
  'international_passport',
  'voters_card',
  'utility_bill',
  'other',
] as const;
export type VendorDocumentType = (typeof VENDOR_DOCUMENT_TYPES)[number];

/** submitted → accepted, or rejected (the vendor sends a new one). */
export type VendorDocumentStatus = 'submitted' | 'accepted' | 'rejected';

/**
 * A KYC file a vendor uploaded. The file is in private storage
 * (PrivateFileStorage), never at a public URL: only the vendor's owner and
 * platform staff can download it, through the API.
 */
@Table({
  tableName: 'vendor_documents',
  underscored: true,
  timestamps: true,
  paranoid: true,
})
export class VendorDocumentModel extends Model<VendorDocumentModel> {
  @Column({ type: DataType.INTEGER, primaryKey: true, autoIncrement: true })
  id: number;

  @ForeignKey(() => VendorModel)
  @Column({ type: DataType.INTEGER, allowNull: false })
  vendor_id: number;

  @Column({ type: DataType.STRING(40), allowNull: false })
  type: VendorDocumentType;

  @Column({ type: DataType.STRING(255), allowNull: false })
  file_key: string;

  @Column({ type: DataType.STRING(255), allowNull: true })
  file_name: string | null;

  @Column({ type: DataType.STRING(64), allowNull: false })
  mime_type: string;

  @Column({ type: DataType.INTEGER, allowNull: false })
  size: number;

  @Column({
    type: DataType.STRING(16),
    allowNull: false,
    defaultValue: 'submitted',
  })
  status: VendorDocumentStatus;

  @Column({ type: DataType.TEXT, allowNull: true })
  review_note: string | null;

  @Column({ type: DataType.INTEGER, allowNull: true })
  reviewed_by: number | null;

  @Column({ type: DataType.DATE, allowNull: true })
  reviewed_at: Date | null;

  @Column({ type: DataType.INTEGER, allowNull: true })
  uploaded_by: number | null;

  @BelongsTo(() => VendorModel, { onDelete: 'CASCADE' })
  vendor: VendorModel;

  @CreatedAt
  @Column
  created_at: Date;

  @UpdatedAt
  @Column
  updated_at: Date;

  @DeletedAt
  @Column
  deleted_at: Date | null;

  /** The storage key stays on the server. */
  toJSON() {
    const json = super.toJSON() as any;
    delete json.file_key;
    return json;
  }
}
