import {
  Column,
  Model,
  Table,
  ForeignKey,
  DataType,
} from 'sequelize-typescript';
import { StoreModel } from './store.model';
import { VendorModel } from './vendor.model';
import { CustomerModel } from 'src/infrastructure/database/models/customer.model';

// Matches 20240729152640-create-store-customer.
@Table({ tableName: 'store_customers', underscored: true })
export class StoreCustomer extends Model<StoreCustomer> {
  @ForeignKey(() => VendorModel)
  @Column({
    type: DataType.INTEGER,
    allowNull: false,
  })
  vendor_id: number;

  @ForeignKey(() => StoreModel)
  @Column({
    type: DataType.INTEGER,
    allowNull: false,
  })
  store_id: number;

  @ForeignKey(() => CustomerModel)
  @Column({
    type: DataType.INTEGER,
    allowNull: false,
  })
  customer_id: number;
}
