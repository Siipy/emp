/* Supabase connection for the membership form.
   Both values are public by design: the database only lets this key call
   join_campaign() and leave_campaign() (see supabase/schema.sql).
   Never put the secret or service_role key here. */
window.EMP_CONFIG = {
  supabaseUrl: "",   // e.g. "https://abcdefgh.supabase.co"
  supabaseKey: ""    // publishable key, "sb_publishable_..." (or the legacy anon key)
};
