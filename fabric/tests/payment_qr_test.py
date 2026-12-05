"""Payment QR images contain only a verified Stripe checkout URL."""
import importlib
from pathlib import Path
import struct
import sys,types,unittest,zlib
pkg=types.ModuleType('fabric_ui');pkg.__path__=[str(Path(__file__).parents[2]/'scripts/startup/fabric_ui')];sys.modules['fabric_ui']=pkg
payment=importlib.import_module('fabric_ui.payment_qr')


class PaymentQR(unittest.TestCase):
    def test_qr_has_a_white_quiet_zone_and_crisp_black_white_pixels(self):
        raw=payment.png('https://checkout.stripe.com/c/pay/fixture')
        self.assertEqual(raw[:8],b'\x89PNG\r\n\x1a\n')
        offset=8;data=b'';width=height=None
        while offset<len(raw):
            length=struct.unpack_from('>I',raw,offset)[0];kind=raw[offset+4:offset+8];payload=raw[offset+8:offset+8+length]
            if kind==b'IHDR':width,height=struct.unpack_from('>II',payload)
            if kind==b'IDAT':data+=payload
            offset+=12+length
        pixels=zlib.decompress(data)
        self.assertEqual(width,height);self.assertGreaterEqual(width,400)
        self.assertEqual(pixels[1:width+1],b'\xff'*width)
        self.assertEqual(set(pixels),{0,255})
    def test_qr_cannot_link_to_a_non_stripe_or_non_https_payment_page(self):
        for url in ['https://attacker.example/pay','http://checkout.stripe.com/pay','file:///private/data']:
            with self.subTest(url=url),self.assertRaises(ValueError):payment.png(url)


if __name__=='__main__':unittest.main()
