import { TokenAuthGuard } from 'src/modules/auth/token-auth.guard';
import { PlatformAdminGuard } from 'src/shared/guards/platform-admin.guard';
import { Body, Controller, Param, Patch , UseGuards } from '@nestjs/common';
import { RiderService } from '../services';

@Controller('riders')
// Platform-admin only until a proper admin module exists.
@UseGuards(TokenAuthGuard, PlatformAdminGuard)
export class RiderController {
    constructor(private _riderService: RiderService) { }

    @Patch(':id/location')
    updateLocation(
        @Param('id') id: number,
        @Body() body: { lat: number; lng: number },
    ) {
        return this._riderService.updateLocation(id, body.lat, body.lng);
    }
}
