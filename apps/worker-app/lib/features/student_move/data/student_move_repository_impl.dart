import '../../../core/api/api_client.dart';
import '../../../core/error/failure.dart';
import '../../../core/error/failure_mapper.dart';
import '../../../core/session/session_repository.dart';
import '../domain/student_move_repository.dart';

class StudentMoveRepositoryImpl implements StudentMoveRepository {
  StudentMoveRepositoryImpl(this._api, this._session);

  final ApiClient _api;
  final SessionRepository _session;

  String _requireToken() {
    final String? token = _session.sessionToken;
    if (token == null || token.isEmpty) throw const UnauthorizedFailure();
    return token;
  }

  @override
  Future<StudentMoveConsentState> state({
    StudentMoveKind kind = StudentMoveKind.rvmStudent,
  }) async {
    final String token = _requireToken();
    try {
      return await _api.studentMoveConsent(authToken: token, kind: kind);
    } catch (error) {
      throw mapError(error);
    }
  }

  @override
  Future<void> accept(String textVersion) async {
    final String token = _requireToken();
    try {
      await _api.acceptStudentMoveConsent(
        authToken: token,
        textVersion: textVersion,
      );
    } catch (error) {
      throw mapError(error);
    }
  }
}
