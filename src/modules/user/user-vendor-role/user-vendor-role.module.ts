import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { UserVendorRoleService } from './user-vendor-role.service';
import { UserVendorRoleRepository } from './user-vendor-role.repository';
import {
  UserModel,
  VendorModel,
  UserVendorRoleModel,
} from 'src/infrastructure';

@Module({
  imports: [
    SequelizeModule.forFeature([UserModel, VendorModel, UserVendorRoleModel]),
  ],
  providers: [UserVendorRoleRepository, UserVendorRoleService],
  // UserVendorRoleController deliberately not mounted: anyone could grant themselves any role on any vendor; owner roles are assigned inside VendorService.create.
  controllers: [],
  exports: [UserVendorRoleRepository, UserVendorRoleService],
})
export class UserVendorRoleModule { }
