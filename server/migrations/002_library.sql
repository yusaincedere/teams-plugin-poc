-- A person's own recordings across meetings.
CREATE INDEX participants_user ON participants (user_key);

-- Turkish-aware search text; must match fold() in server/search.ts.
CREATE FUNCTION tr_fold(value text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN lower(translate(value, 'İIıŞşÇçĞğÜüÖöÂâÎîÛû', 'iiissccgguuooaaiiuu'));
