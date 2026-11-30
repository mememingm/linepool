-- New one-time code platforms with templates observed in OwnLine. Prices are in US cents.
DO $ownline$
BEGIN
  IF COALESCE(current_setting('app.site_id', true),'') <> 'ownline' THEN RETURN; END IF;

  INSERT INTO ownline_otp_platforms(id,name,points_price,enabled,sort_order,keywords) VALUES
    ('aol','AOL',10,true,210,ARRAY['aol:','[aol]','your aol verification code']),
    ('temu','Temu',10,true,220,ARRAY['temu:','[temu]','your temu verification code']),
    ('walmart','Walmart',10,true,230,ARRAY['[walmart]','your walmart verification code']),
    ('shopify','Shopify',10,true,240,ARRAY['shopify 验证码','shopify 驗證碼','shopify verification code','your shopify code']),
    ('doordash','DoorDash',10,true,250,ARRAY['doordash verification code','your doordash code','[doordash]']),
    ('lyft','Lyft',10,true,260,ARRAY[' lyft ','lyft:','[lyft]']),
    ('airbnb','Airbnb',10,true,270,ARRAY['airbnb verification code','your airbnb code','[airbnb]']);
END $ownline$;
