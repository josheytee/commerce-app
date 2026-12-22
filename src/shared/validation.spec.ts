import { ArgumentMetadata, BadRequestException, ValidationPipe } from '@nestjs/common';
import { GLOBAL_VALIDATION_OPTIONS } from './validation';
import { CreateOrderDirectDto } from 'src/modules/vendor/orders/dto/create-order-direct.dto';
import { CreateOrderFromCartDto } from 'src/modules/vendor/orders/dto/create-order-from-cart.dto';
import { OnboardVendorDto } from 'src/modules/vendor/onboarding/dto';

const pipe = new ValidationPipe(GLOBAL_VALIDATION_OPTIONS);
const body = (metatype: any): ArgumentMetadata => ({ type: 'body', metatype });
const KEY = '550e8400-e29b-41d4-a716-446655440000';

describe('global validation', () => {
  it('rejects negative quantities in direct checkout', async () => {
    await expect(
      pipe.transform(
        { items: [{ variant_id: 1, quantity: -5, store_id: 1, vendor_id: 1 }], address_id: 1, idempotency_key: KEY },
        body(CreateOrderDirectDto),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('strips fields a DTO does not declare', async () => {
    const out = await pipe.transform(
      { business_name: 'Shop', slug: 'shop', business_phone: '+2348012345678', category_id: 2, is_verified: true, status: 'active', user_id: 1 },
      body(OnboardVendorDto),
    );
    expect(out.is_verified).toBeUndefined();
    expect(out.status).toBeUndefined();
    expect(out.user_id).toBeUndefined();
    expect(out.business_name).toBe('Shop');
  });

  it('keeps shipping_address_id on checkout from cart', async () => {
    const out = await pipe.transform(
      { shipping_address_id: 456, idempotency_key: KEY },
      body(CreateOrderFromCartDto),
    );
    expect(out.shipping_address_id).toBe(456);
  });
});
