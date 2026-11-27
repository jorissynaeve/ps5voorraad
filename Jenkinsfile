pipeline {
    agent any

    environment {
        APP_NAME = 'ps5voorraad'
    }

    options {
        timestamps()
        disableConcurrentBuilds()
    }

    stages {

        stage('Checkout') {
            steps {
                git branch: 'main',
                    url: 'https://github.com/jorissynaeve/ps5voorraad.git',
                    credentialsId: 'git'
            }
        }

        stage('Docker Compose Build') {
            steps {
                sh '''
                    docker compose build
                '''
            }
        }

        stage('Docker Compose Deploy') {
            steps {
                // Secret text credential in Jenkins met als id 'ntfy-topic' (je geheime ntfy-topic)
                withCredentials([string(credentialsId: 'ntfy-topic', variable: 'NTFY_TOPIC')]) {
                    sh '''
                        docker compose down || true
                        docker compose up -d
                    '''
                }
            }
        }

        stage('Verify') {
            steps {
                sh '''
                    docker ps
                    sleep 15
                    docker logs --tail 30 $APP_NAME || true
                '''
            }
        }
    }
}
