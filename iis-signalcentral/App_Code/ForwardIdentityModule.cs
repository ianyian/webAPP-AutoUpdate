using System;
using System.Web;

namespace SignalCentral
{
    // URL Rewrite runs before IIS authentication, so {AUTH_USER} is always empty in the
    // rewrite rule. This module runs after Windows Authentication and before ARR proxies
    // the request, replacing any client-supplied X-IIS-User with the authenticated identity.
    public sealed class ForwardIdentityModule : IHttpModule
    {
        private const string HeaderName = "X-IIS-User";

        public void Init(HttpApplication application)
        {
            application.PostAuthenticateRequest += OnPostAuthenticateRequest;
        }

        private static void OnPostAuthenticateRequest(object sender, EventArgs e)
        {
            HttpContext context = ((HttpApplication)sender).Context;
            context.Request.Headers.Remove(HeaderName);
            var user = context.User;
            if (user != null && user.Identity != null && user.Identity.IsAuthenticated && !string.IsNullOrEmpty(user.Identity.Name))
            {
                context.Request.Headers.Set(HeaderName, user.Identity.Name);
            }
        }

        public void Dispose()
        {
        }
    }
}
