import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, inject, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { DOCUMENT } from '@angular/common';
import { Validators, FormGroup, FormControl, ReactiveFormsModule } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { ListErrorsComponent } from '../../shared/components/list-errors.component';
import { Errors } from '../models/errors.model';
import { UserService } from './services/user.service';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { EMPTY, Observable, from, of, throwError } from 'rxjs';
import { catchError, map, switchMap } from 'rxjs/operators';

interface Grecaptcha {
  ready(callback: () => void): void;
  execute(siteKey: string, options: { action: string }): Promise<string>;
}

declare global {
  interface Window {
    grecaptcha?: Grecaptcha;
    __onRecaptchaLoaded__?: () => void;
  }
}

interface AuthForm {
  email: FormControl<string>;
  password: FormControl<string>;
  username?: FormControl<string>;
}

@Component({
  selector: 'app-auth-page',
  templateUrl: './auth.component.html',
  imports: [RouterLink, ListErrorsComponent, ReactiveFormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export default class AuthComponent implements OnInit {
  private static recaptchaScriptPromise: Promise<void> | null = null;

  readonly recaptchaSiteKey = '6Lfv7tgsAAAAAH68-waOgy3OYHkunXpl91PHzHkp';
  readonly recaptchaVerifyUrl = 'http://localhost:8080/recaptcha/verify';
  authType = '';
  title = '';
  errors = signal<Errors>({ errors: {} });
  isSubmitting = signal(false);
  authForm: FormGroup<AuthForm>;
  destroyRef = inject(DestroyRef);
  private readonly document = inject(DOCUMENT);

  constructor(
    private readonly route: ActivatedRoute,
    private readonly router: Router,
    private readonly userService: UserService,
    private readonly http: HttpClient,
  ) {
    this.authForm = new FormGroup<AuthForm>({
      email: new FormControl('', {
        validators: [Validators.required],
        nonNullable: true,
      }),
      password: new FormControl('', {
        validators: [Validators.required],
        nonNullable: true,
      }),
    });
  }

  ngOnInit(): void {
    this.authType = this.route.snapshot.url.at(-1)!.path;
    this.title = this.authType === 'login' ? 'Sign in' : 'Sign up';
    if (this.authType === 'register') {
      this.authForm.addControl(
        'username',
        new FormControl('', {
          validators: [Validators.required],
          nonNullable: true,
        }),
      );
    }
  }

  submitForm(): void {
    this.isSubmitting.set(true);
    this.errors.set({ errors: {} });

    const observable =
      this.authType === 'login'
        ? this.userService.login(this.authForm.value as { email: string; password: string })
        : this.getRecaptchaTokenForSignup().pipe(
            switchMap(token => this.verifyCaptchaToken(token)),
            switchMap(isValid => {
              if (!isValid) {
                this.setCaptchaValidationError('Validation captcha refusee par le serveur.');
                this.isSubmitting.set(false);
                return EMPTY;
              }

              return this.userService.register(
                this.authForm.value as {
                  email: string;
                  password: string;
                  username: string;
                },
              );
            }),
            catchError(() => {
              this.setCaptchaValidationError('Captcha indisponible, veuillez reessayer.');
              this.isSubmitting.set(false);
              return EMPTY;
            }),
          );

    observable.pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: () => void this.router.navigate(['/']),
      error: err => {
        this.errors.set(err);
        this.isSubmitting.set(false);
      },
    });
  }

  private getRecaptchaTokenForSignup(): Observable<string> {
    return from(this.loadRecaptchaScript()).pipe(
      switchMap(() => {
        const grecaptcha = window.grecaptcha;

        if (!grecaptcha) {
          return throwError(() => new Error('reCAPTCHA is not available'));
        }

        return from(
          new Promise<string>((resolve, reject) => {
            grecaptcha.ready(() => {
              grecaptcha
                .execute(this.recaptchaSiteKey, { action: 'signup' })
                .then(token => {
                  if (!token) {
                    reject(new Error('Empty reCAPTCHA token'));
                    return;
                  }

                  resolve(token);
                })
                .catch(reject);
            });
          }),
        );
      }),
    );
  }

  private verifyCaptchaToken(token: string): Observable<boolean> {
    return this.http
      .post<unknown>(this.recaptchaVerifyUrl, token, {
        headers: {
          'Content-Type': 'text/plain',
        },
      })
      .pipe(
        map(response => this.extractCaptchaValidationStatus(response)),
        catchError(() => of(false)),
      );
  }

  private extractCaptchaValidationStatus(response: unknown): boolean {
    if (typeof response === 'boolean') {
      return response;
    }

    if (typeof response !== 'object' || response === null) {
      return false;
    }

    const payload = response as Record<string, unknown>;
    const status = payload['success'] ?? payload['valid'] ?? payload['isValid'];
    return typeof status === 'boolean' ? status : false;
  }

  private loadRecaptchaScript(): Promise<void> {
    if (window.grecaptcha) {
      return Promise.resolve();
    }

    if (AuthComponent.recaptchaScriptPromise) {
      return AuthComponent.recaptchaScriptPromise;
    }

    AuthComponent.recaptchaScriptPromise = new Promise<void>((resolve, reject) => {
      window.__onRecaptchaLoaded__ = () => {
        resolve();
        delete window.__onRecaptchaLoaded__;
      };

      const existingScript = this.document.getElementById('google-recaptcha-script') as HTMLScriptElement | null;
      if (existingScript) {
        if (window.grecaptcha) {
          resolve();
          return;
        }

        existingScript.addEventListener('load', () => resolve(), { once: true });
        existingScript.addEventListener(
          'error',
          () => {
            AuthComponent.recaptchaScriptPromise = null;
            delete window.__onRecaptchaLoaded__;
            reject(new Error('Failed to load reCAPTCHA script'));
          },
          { once: true },
        );
        return;
      }

      const script = this.document.createElement('script');
      script.id = 'google-recaptcha-script';
      script.src = `https://www.google.com/recaptcha/api.js?onload=__onRecaptchaLoaded__&render=${this.recaptchaSiteKey}`;
      script.async = true;
      script.defer = true;
      script.onerror = () => {
        AuthComponent.recaptchaScriptPromise = null;
        delete window.__onRecaptchaLoaded__;
        reject(new Error('Failed to load reCAPTCHA script'));
      };
      this.document.head.appendChild(script);
    });

    return AuthComponent.recaptchaScriptPromise;
  }

  private setCaptchaValidationError(message: string): void {
    this.errors.set({
      errors: {
        ...this.errors().errors,
        captcha: message,
      },
    });
  }
}
