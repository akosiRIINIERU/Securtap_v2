from django.urls import path

from . import team, views

urlpatterns = [
    path("signup/", views.SignUpView.as_view()),
    path("verify/", views.VerifyCodeView.as_view()),
    path("resend/", views.ResendCodeView.as_view()),
    path("recover/", views.RecoverView.as_view()),
    path("login/", views.LoginView.as_view()),
    path("refresh/", views.RefreshView.as_view()),
    path("logout/", views.LogoutView.as_view()),
    path("user/", views.UserView.as_view()),
    path("team/", team.TeamView.as_view()),
]
