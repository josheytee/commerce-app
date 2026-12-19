import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { PlatformAdminGuard } from 'src/shared/guards/platform-admin.guard';
import { imageUploadOptions } from 'src/modules/vendor/media/image-upload';
import type { AdminActor } from '../vendors/admin-vendor.service';
import { AdminCategoryService } from './admin-category.service';
import { CreateCategoryDto, UpdateCategoryDto } from './admin-category.dto';

function actor(req: Request): AdminActor {
  return { userId: (req as any).user.id, ip: req.ip, userAgent: req.headers['user-agent'] };
}

@ApiTags('Admin - Categories')
@ApiBearerAuth()
@UseGuards(TokenAuthGuard, PlatformAdminGuard)
@Controller('admin/categories')
export class AdminCategoryController {
  constructor(private readonly categories: AdminCategoryService) {}

  @Get()
  @ApiOperation({ summary: 'Every category, hidden ones too, with vendor and product counts' })
  list() {
    return this.categories.list();
  }

  @Post()
  @ApiOperation({ summary: 'Add a main category or a subcategory' })
  create(@Req() req: Request, @Body() body: CreateCategoryDto) {
    return this.categories.create(body, actor(req));
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Change a category: name, web address, parent, order, shown or hidden, SEO' })
  update(@Req() req: Request, @Param('id', ParseIntPipe) id: number, @Body() body: UpdateCategoryDto) {
    return this.categories.update(id, body, actor(req));
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Delete a category no business uses and with no subcategories (409 otherwise)' })
  remove(@Req() req: Request, @Param('id', ParseIntPipe) id: number) {
    return this.categories.remove(id, actor(req));
  }

  @Post(':id/image')
  @HttpCode(200)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('image', imageUploadOptions()))
  @ApiOperation({ summary: "Upload the category's picture (replaces the old one)" })
  setImage(@Req() req: Request, @Param('id', ParseIntPipe) id: number, @UploadedFile() file: Express.Multer.File) {
    return this.categories.setImage(id, file, actor(req));
  }

  @Delete(':id/image')
  @ApiOperation({ summary: "Remove the category's picture" })
  removeImage(@Req() req: Request, @Param('id', ParseIntPipe) id: number) {
    return this.categories.removeImage(id, actor(req));
  }
}
