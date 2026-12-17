// src/modules/session.module.ts
import { Module } from '@nestjs/common';
import { SequelizeModule } from '@nestjs/sequelize';
import { SessionService } from './session.service';
import { SessionModel } from 'src/infrastructure';

@Module({
  imports: [SequelizeModule.forFeature([SessionModel])],
  controllers: [],
  providers: [SessionService],
  exports: [SessionService],
})
export class SessionModule { }
