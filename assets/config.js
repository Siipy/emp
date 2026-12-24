/* Supabase connection for the membership form.
   These values are public by design: the database only lets this key call
   join_campaign() and remove_star() (see supabase/schema.sql and star-signup.sql).
   Never put the secret or service_role key here. */
window.EMP_CONFIG = {
  supabaseUrl: "https://qcpxvlskszgglzvrxdsz.supabase.co",
  supabaseKey: "sb_publishable_c_IO9XLUwarIbm6wv7-x6Q_3uy0go5g",
  campaign: "end-marginal-pricing"   // this site's list in the shared members table
};
